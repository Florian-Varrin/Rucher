use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc::UnboundedSender;

// The protocol caps a line at 16 Mi UTF-16 units; each takes at most 3 UTF-8 bytes.
const MAX_LINE_LENGTH: usize = 3 * 16 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RelayEvent {
    Line { line: String },
    Close { error: Option<String> },
}

type Connections = Arc<Mutex<HashMap<u32, UnboundedSender<String>>>>;

#[derive(Default)]
pub struct Relay {
    connections: Connections,
    next_id: AtomicU32,
    generation: AtomicU64,
}

impl Relay {
    pub fn send(&self, id: u32, mut line: String) -> bool {
        if !line.ends_with('\n') {
            line.push('\n');
        }
        match self.connections.lock().unwrap().get(&id) {
            Some(sender) => sender.send(line).is_ok(),
            None => false,
        }
    }

    pub fn close(&self, id: u32) {
        self.connections.lock().unwrap().remove(&id);
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    // Bumped under the lock so a connect that started before it cannot register afterwards.
    pub fn close_all(&self) {
        let mut connections = self.connections.lock().unwrap();
        self.generation.fetch_add(1, Ordering::SeqCst);
        connections.clear();
    }

    #[cfg(unix)]
    pub async fn connect(
        &self,
        path: &str,
        generation: u64,
        sink: impl Fn(RelayEvent) -> bool + Send + 'static,
    ) -> std::io::Result<u32> {
        use tokio::io::{AsyncWriteExt, BufReader};

        let stream = tokio::net::UnixStream::connect(path).await?;
        let (read_half, mut write_half) = stream.into_split();
        let (sender, mut receiver) = tokio::sync::mpsc::unbounded_channel::<String>();
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut connections = self.connections.lock().unwrap();
            if self.generation() != generation {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::Interrupted,
                    "page reloaded",
                ));
            }
            connections.insert(id, sender);
        }

        tokio::spawn(async move {
            while let Some(line) = receiver.recv().await {
                if write_half.write_all(line.as_bytes()).await.is_err() {
                    return;
                }
            }
            let _ = write_half.shutdown().await;
        });

        let connections = Arc::clone(&self.connections);
        tokio::spawn(async move {
            let mut reader = BufReader::new(read_half);
            loop {
                match next_line(&mut reader).await {
                    Ok(Some(line)) => {
                        if !sink(RelayEvent::Line { line }) {
                            break;
                        }
                    }
                    Ok(None) => {
                        sink(RelayEvent::Close { error: None });
                        break;
                    }
                    Err(e) => {
                        sink(RelayEvent::Close {
                            error: Some(e.to_string()),
                        });
                        break;
                    }
                }
            }
            connections.lock().unwrap().remove(&id);
        });
        Ok(id)
    }
}

#[cfg(unix)]
async fn next_line(
    reader: &mut tokio::io::BufReader<tokio::net::unix::OwnedReadHalf>,
) -> std::io::Result<Option<String>> {
    use tokio::io::AsyncBufReadExt;

    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return if buf.is_empty() {
                Ok(None)
            } else {
                line_from(buf)
            };
        }
        if let Some(index) = available.iter().position(|&byte| byte == b'\n') {
            if buf.len() + index > MAX_LINE_LENGTH {
                return Err(too_long());
            }
            buf.extend_from_slice(&available[..index]);
            reader.consume(index + 1);
            return line_from(buf);
        }
        if buf.len() + available.len() > MAX_LINE_LENGTH {
            return Err(too_long());
        }
        buf.extend_from_slice(available);
        let consumed = available.len();
        reader.consume(consumed);
    }
}

#[cfg(unix)]
fn line_from(mut buf: Vec<u8>) -> std::io::Result<Option<String>> {
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    if buf.len() > MAX_LINE_LENGTH {
        return Err(too_long());
    }
    String::from_utf8(buf)
        .map(Some)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
}

#[cfg(unix)]
fn too_long() -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        format!("Line longer than {MAX_LINE_LENGTH} bytes"),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{UnixListener, UnixStream};
    use tokio::sync::mpsc;

    static SEQ: AtomicUsize = AtomicUsize::new(0);

    fn socket_path() -> String {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir()
            .join(format!("rucher-relay-{}-{n}.sock", std::process::id()))
            .to_string_lossy()
            .into_owned()
    }

    async fn setup() -> (
        Relay,
        u32,
        UnixStream,
        mpsc::UnboundedReceiver<RelayEvent>,
        String,
    ) {
        let path = socket_path();
        let listener = UnixListener::bind(&path).unwrap();
        let relay = Relay::default();
        let (tx, rx) = mpsc::unbounded_channel();
        let id = relay
            .connect(&path, relay.generation(), move |e| tx.send(e).is_ok())
            .await
            .unwrap();
        let (server, _) = listener.accept().await.unwrap();
        (relay, id, server, rx, path)
    }

    #[tokio::test]
    async fn delivers_server_lines() {
        let (_relay, _id, mut server, mut rx, path) = setup().await;
        server.write_all(b"hello\nworld\n").await.unwrap();
        assert_eq!(
            rx.recv().await,
            Some(RelayEvent::Line {
                line: "hello".into()
            })
        );
        assert_eq!(
            rx.recv().await,
            Some(RelayEvent::Line {
                line: "world".into()
            })
        );
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn sends_lines_with_a_newline() {
        let (relay, id, server, _rx, path) = setup().await;
        assert!(relay.send(id, "a".into()));
        assert!(relay.send(id, "b\n".into()));
        let mut lines = BufReader::new(server).lines();
        assert_eq!(lines.next_line().await.unwrap().as_deref(), Some("a"));
        assert_eq!(lines.next_line().await.unwrap().as_deref(), Some("b"));
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn server_close_ends_the_connection() {
        let (relay, id, server, mut rx, path) = setup().await;
        drop(server);
        assert_eq!(rx.recv().await, Some(RelayEvent::Close { error: None }));
        for _ in 0..50 {
            if !relay.send(id, "x".into()) {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(!relay.send(id, "x".into()));
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn close_shuts_the_write_half() {
        let (relay, id, server, _rx, path) = setup().await;
        relay.close(id);
        assert!(!relay.send(id, "x".into()));
        let mut lines = BufReader::new(server).lines();
        assert_eq!(lines.next_line().await.unwrap(), None);
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn a_refusing_sink_closes_the_connection() {
        let path = socket_path();
        let listener = UnixListener::bind(&path).unwrap();
        let relay = Relay::default();
        let id = relay
            .connect(&path, relay.generation(), |_| false)
            .await
            .unwrap();
        let (mut server, _) = listener.accept().await.unwrap();
        server.write_all(b"hello\n").await.unwrap();
        for _ in 0..100 {
            if !relay.send(id, "x".into()) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(!relay.send(id, "x".into()));
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn close_all_closes_every_connection() {
        let path = socket_path();
        let listener = UnixListener::bind(&path).unwrap();
        let relay = Relay::default();
        let a = relay
            .connect(&path, relay.generation(), |_| true)
            .await
            .unwrap();
        let (sa, _) = listener.accept().await.unwrap();
        let b = relay
            .connect(&path, relay.generation(), |_| true)
            .await
            .unwrap();
        let (sb, _) = listener.accept().await.unwrap();
        relay.close_all();
        assert!(!relay.send(a, "x".into()));
        assert!(!relay.send(b, "x".into()));
        for server in [sa, sb] {
            let mut lines = BufReader::new(server).lines();
            assert_eq!(lines.next_line().await.unwrap(), None);
        }
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn connect_with_a_stale_generation_is_refused() {
        let path = socket_path();
        let listener = UnixListener::bind(&path).unwrap();
        let relay = Relay::default();
        let generation = relay.generation();
        relay.close_all();
        let err = relay
            .connect(&path, generation, |_| true)
            .await
            .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::Interrupted);
        assert!(relay.connections.lock().unwrap().is_empty());
        let (server, _) = listener.accept().await.unwrap();
        let mut lines = BufReader::new(server).lines();
        assert_eq!(lines.next_line().await.unwrap(), None);
        let _ = std::fs::remove_file(path);
    }

    #[tokio::test]
    async fn a_line_over_the_cap_closes_the_connection() {
        let (_relay, _id, mut server, mut rx, path) = setup().await;
        let mut huge = vec![b'a'; MAX_LINE_LENGTH + 1];
        huge.push(b'\n');
        server.write_all(&huge).await.unwrap();
        match rx.recv().await {
            Some(RelayEvent::Close { error: Some(error) }) => {
                assert!(error.contains("Line longer than"));
            }
            other => panic!("expected a close, got {other:?}"),
        }
        let _ = std::fs::remove_file(path);
    }
}
