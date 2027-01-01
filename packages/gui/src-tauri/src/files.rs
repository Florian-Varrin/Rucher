use std::path::{Path, PathBuf};

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn absolute_env(name: &str) -> Option<PathBuf> {
    let value = std::env::var_os(name)?;
    let path = PathBuf::from(value);
    path.is_absolute().then_some(path)
}

// Same roots as the CLI: RUCHER_HOME/config, else XDG_CONFIG_HOME/rucher, else ~/.config/rucher.
pub fn config_root() -> Option<PathBuf> {
    if let Some(home) = absolute_env("RUCHER_HOME") {
        return Some(home.join("config"));
    }
    let base = absolute_env("XDG_CONFIG_HOME").or_else(|| home_dir().map(|home| home.join(".config")))?;
    Some(base.join("rucher"))
}

fn inside(root: &Path, path: &Path) -> bool {
    path.starts_with(root)
}

fn resolved(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("Not an absolute path: {}", path.display()));
    }
    if path
        .symlink_metadata()
        .map(|found| found.file_type().is_symlink())
        .unwrap_or(false)
    {
        return Err(format!("Refusing a link: {}", path.display()));
    }
    if path.exists() {
        return path.canonicalize().map_err(|error| error.to_string());
    }
    let parent = path
        .parent()
        .ok_or_else(|| format!("No folder for {}", path.display()))?;
    let name = path
        .file_name()
        .ok_or_else(|| format!("No file name: {}", path.display()))?;
    let real_parent = if parent.exists() {
        parent.canonicalize().map_err(|error| error.to_string())?
    } else {
        parent.to_path_buf()
    };
    Ok(real_parent.join(name))
}

/// Opens a file of Rucher's config folder, never a path outside it.
pub fn open_rucher_file(path: &Path) -> Result<(), String> {
    let root = config_root().ok_or_else(|| "No Rucher config folder".to_string())?;
    let root = if root.exists() {
        root.canonicalize().map_err(|error| error.to_string())?
    } else {
        root
    };
    let real = resolved(path)?;
    if !inside(&root, &real) {
        return Err(format!("Not a Rucher file: {}", path.display()));
    }
    open::that_detached(&real).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_a_file_under_the_config_root_is_accepted() {
        let folder = std::env::temp_dir().join(format!("rucher-open-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(folder.join("config")).unwrap();
        std::env::set_var("RUCHER_HOME", &folder);
        let inside = folder.join("config").join("config.json");
        fs::write(&inside, "{}\n").unwrap();
        assert!(resolved(&inside).is_ok());
        let root = config_root().unwrap().canonicalize().unwrap();
        assert!(inside_root(&root, &resolved(&inside).unwrap()));
        let outside = folder.join("secret.json");
        fs::write(&outside, "{}\n").unwrap();
        assert!(!inside_root(&root, &resolved(&outside).unwrap()));
        let _ = fs::remove_dir_all(&folder);
    }

    fn inside_root(root: &Path, path: &Path) -> bool {
        path.starts_with(root)
    }
}
