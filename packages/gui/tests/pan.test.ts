// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { dragToPan } from '../src/ui/pan.ts';

let box: HTMLElement;
let unmount: () => void;

function size(width: number, height: number): void {
  const sizes = {
    clientWidth: 400,
    offsetWidth: 400,
    clientHeight: 300,
    offsetHeight: 300,
    scrollWidth: width,
    scrollHeight: height,
  };
  for (const [name, value] of Object.entries(sizes)) {
    Object.defineProperty(box, name, { value, configurable: true });
  }
}

beforeEach(() => {
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    setup() {
      const { movable, panning, hover, press } = dragToPan();
      return () =>
        h(
          'div',
          {
            class: { movable: movable.value, panning: panning.value },
            onMouseover: hover,
            onMousedown: press,
          },
          [h('button', h('span', 'Step'))],
        );
    },
  });
  app.mount(host);
  box = host.firstElementChild as HTMLElement;
  size(1000, 800);
  unmount = () => {
    app.unmount();
    host.remove();
  };
});
afterEach(() => unmount());

function mouse(target: EventTarget, type: string, x: number, y: number, more = {}): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    buttons: 1,
    ...more,
  });
  target.dispatchEvent(event);
  return event;
}

const at = () => [box.scrollLeft, box.scrollTop];

test('a drag on the empty area moves the content with the pointer until the release', async () => {
  box.scrollLeft = 100;
  box.scrollTop = 50;
  mouse(box, 'mouseover', 200, 200);
  await nextTick();
  expect(box.className).toBe('movable');
  expect(mouse(box, 'mousedown', 200, 200).defaultPrevented).toBe(true);
  mouse(window, 'mousemove', 150, 180);
  await nextTick();
  expect(at()).toEqual([150, 70]);
  expect(box.className).toBe('movable panning');
  mouse(window, 'mouseup', 150, 180);
  mouse(window, 'mousemove', 100, 100);
  await nextTick();
  expect(at()).toEqual([150, 70]);
  expect(box.className).toBe('movable');
});

test('a press on a step, a scrollbar or with another button starts no drag', () => {
  const press = (target: Element, x: number, y: number, more = {}) => {
    const event = mouse(target, 'mousedown', x, y, more);
    mouse(window, 'mousemove', x - 50, y - 50);
    expect(event.defaultPrevented).toBe(false);
    expect(at()).toEqual([0, 0]);
  };
  press(box.querySelector('span')!, 200, 200);
  press(box, 200, 295);
  press(box, 395, 200);
  press(box, 200, 200, { button: 2 });
});

test('content that fits shows no hand', async () => {
  size(400, 300);
  mouse(box, 'mouseover', 200, 200);
  mouse(box, 'mousedown', 200, 200);
  await nextTick();
  expect(box.className).toBe('');
});

test('a release missed outside the window ends the drag', () => {
  mouse(box, 'mousedown', 200, 200);
  mouse(window, 'mousemove', 150, 150, { buttons: 0 });
  mouse(window, 'mousemove', 100, 100);
  expect(at()).toEqual([0, 0]);
});
