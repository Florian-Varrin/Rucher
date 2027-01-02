import { nextTick } from 'vue';

// Opens a ui/Select.vue field and gives the entries of its list.
export async function openSelect(field: HTMLElement): Promise<HTMLElement[]> {
  if (field.getAttribute('aria-expanded') !== 'true') field.click();
  await nextTick();
  const list = document.getElementById(field.getAttribute('aria-controls')!)!;
  return [...list.querySelectorAll<HTMLElement>('[role="option"]')];
}

export async function choose(field: HTMLElement, value: string): Promise<void> {
  const options = await openSelect(field);
  options.find((option) => option.dataset.value === value)!.click();
  await nextTick();
}
