import { LIMITS } from './engine.js';

export function addSlider(container, { key, label, id = key }, onInput) {
  const wrapper = globalThis.document.createDocumentFragment();
  const caption = globalThis.document.createElement('label');
  caption.htmlFor = id;
  caption.append(`${label} `);
  const output = globalThis.document.createElement('output');
  output.id = `${id}-value`;
  output.htmlFor = id;
  caption.append(output);
  const input = globalThis.document.createElement('input');
  input.type = 'range';
  input.id = id;
  input.min = LIMITS[key].min;
  input.max = LIMITS[key].max;
  input.step = LIMITS[key].step;
  input.addEventListener('input', () => onInput(key, Number(input.value)));
  wrapper.append(caption, input);
  container.append(wrapper);
}

export function addSelect(container, { id, label, labels, ids }, onChange) {
  const caption = globalThis.document.createElement('label');
  caption.htmlFor = id;
  caption.textContent = label;
  const select = globalThis.document.createElement('select');
  select.id = id;
  ids.forEach((optionId) => {
    const option = globalThis.document.createElement('option');
    option.value = optionId;
    option.textContent = labels[optionId];
    select.append(option);
  });
  select.addEventListener('change', () => onChange(select.value));
  container.append(caption, select);
}

export function formatValue(value) {
  return Number(Number(value).toFixed(2));
}
