import './site.js';
import { menus, variantsByMenu, allOccasions, allCuisines, filterRows } from './food-picker-menus.js';

const root = document.getElementById('food-picker');
const filters = { occasion: allOccasions, cuisine: allCuisines };
const maxCandidates = 12;
const pageSize = 8;
const palette = ['a', 'b', 'c', 'd', 'e', 'f'];
const candidateList = root.querySelector('.candidate-list');
const catalogCount = root.querySelector('.catalog-count');
const catalogEmpty = root.querySelector('.catalog-empty');
const bulkAdd = root.querySelector('.bulk-add');
const bulkAddLabel = bulkAdd.querySelector('span');
const moreButton = root.querySelector('.more-button');
const selectedTray = root.querySelector('.selected-tray');
const selectedList = root.querySelector('.selected-list');
const count = root.querySelector('.menu-count strong');
const disc = root.querySelector('.wheel-disc');
const wheelEmpty = root.querySelector('.wheel-empty');
const hub = root.querySelector('.wheel-hub');
const pointer = root.querySelector('.wheel-pointer');
const result = root.querySelector('.wheel-result');
const spin = root.querySelector('.spin-button');
const spinText = spin.querySelector('span');
const reset = root.querySelector('.reset-button');
const customForm = root.querySelector('.custom-form');
const customInput = customForm.elements.menu;
const customAdd = root.querySelector('.custom-add');
const customMessage = root.querySelector('.custom-message');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let selected = [];
let visibleCount = pageSize;
let winner;
let rotation = 0;
let spinning = false;

const filterButtons = Object.entries(filterRows).flatMap(([key, rows]) => {
  const set = root.querySelector(`[data-filter='${key}']`);
  return rows.flatMap((values) => {
    const row = document.createElement('div');
    row.className = 'filter-row';
    set.append(row);
    return values.map((value) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'filter-chip';
      if (key === 'occasion') {
        const hash = document.createElement('span');
        hash.className = 'hash';
        hash.setAttribute('aria-hidden', 'true');
        hash.textContent = '#';
        button.append(hash);
        button.setAttribute('aria-label', `#${value}`);
      }
      button.append(value);
      if (key === 'cuisine' && value !== allCuisines) {
        const clear = document.createElement('span');
        clear.className = 'filter-clear';
        clear.setAttribute('aria-hidden', 'true');
        clear.textContent = '×';
        button.append(clear);
      }
      button.addEventListener('click', () => {
        const next = key === 'cuisine' && filters[key] === value ? allCuisines : value;
        if (filters[key] === next) return;
        filters[key] = next;
        visibleCount = pageSize;
        renderCatalog();
      });
      row.append(button);
      return { key, value, button };
    });
  });
});

const menuOptions = menus.map((menu) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu-option';
  const text = document.createElement('span');
  text.className = 'menu-name';
  text.textContent = menu.name;
  const mark = document.createElement('span');
  mark.className = 'option-mark';
  mark.setAttribute('aria-hidden', 'true');
  button.append(text, mark);
  button.addEventListener('click', () => toggleMenu(menu));
  candidateList.append(button);
  return { menu, button, mark };
});

function matchingOptions() {
  return menuOptions.filter(({ menu }) => (
    (filters.occasion === allOccasions || menu.occasions.includes(filters.occasion)) &&
    (filters.cuisine === allCuisines || menu.cuisine === filters.cuisine)
  ));
}

function remainingMatches() {
  return matchingOptions().map(({ menu }) => menu).filter((menu) => !selected.includes(menu));
}

function renderCatalog() {
  const matching = matchingOptions();
  const visible = new Set(matching.slice(0, visibleCount));
  catalogCount.textContent = `메뉴 ${matching.length}개`;
  catalogEmpty.hidden = matching.length > 0;
  moreButton.hidden = matching.length <= visibleCount;
  filterButtons.forEach(({ key, value, button }) => button.setAttribute('aria-pressed', String(filters[key] === value)));
  menuOptions.forEach((option) => { option.button.hidden = !visible.has(option); });
  updateMenuOptions();
}

function updateMenuOptions() {
  const slots = maxCandidates - selected.length;
  const full = slots === 0;
  const remaining = remainingMatches().length;
  bulkAddLabel.textContent = full ? '룰렛이 가득 찼어요' : remaining > slots ? '랜덤 담기' : '전부 담기';
  bulkAdd.setAttribute('aria-disabled', String(spinning || full || remaining === 0));
  customAdd.setAttribute('aria-disabled', String(spinning || full));
  menuOptions.forEach(({ menu, button, mark }) => {
    const added = selected.includes(menu);
    button.setAttribute('aria-pressed', String(added));
    button.setAttribute('aria-disabled', String(spinning || (full && !added)));
    mark.textContent = added ? '✓' : '+';
  });
  for (const button of selectedList.children) button.setAttribute('aria-disabled', String(spinning));
}

function renderSelected() {
  selectedTray.hidden = selected.length === 0;
  const buttons = selected.map((menu, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'selected-chip';
    button.setAttribute('aria-label', `${menu.name} 빼기`);
    const name = document.createElement('span');
    name.className = 'menu-name';
    name.textContent = menu.name;
    const close = document.createElement('span');
    close.className = 'chip-remove';
    close.setAttribute('aria-hidden', 'true');
    close.textContent = '×';
    button.append(name, close);
    button.addEventListener('click', () => {
      if (!toggleMenu(menu)) return;
      const nextChip = selectedList.children[Math.min(index, selected.length - 1)];
      const matchingButton = menuOptions.find((option) => option.menu === menu && !option.button.hidden)?.button;
      (nextChip ?? matchingButton ?? filterButtons[0].button).focus();
    });
    return button;
  });
  selectedList.replaceChildren(...buttons);
}

function toggleMenu(menu) {
  if (spinning) return false;
  const added = selected.includes(menu);
  if (!added && selected.length === maxCandidates) return false;
  setSelected(added ? selected.filter((item) => item !== menu) : [...selected, menu]);
  return true;
}

function setSelected(nextSelection) {
  selected = nextSelection;
  setCustomMessage('');
  winner = undefined;
  renderWheel();
}

function cleanName(name) {
  return name.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

function nameKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

const catalogByName = new Map(menus.map((menu) => [nameKey(menu.name), menu]));
for (const [name, variants] of Object.entries(variantsByMenu)) {
  const menu = catalogByName.get(nameKey(name));
  for (const variant of variants) catalogByName.set(nameKey(variant), menu);
}

function menuFromName(name) {
  return catalogByName.get(nameKey(name)) ?? { name };
}

function setCustomMessage(message, invalid = false) {
  customMessage.textContent = message;
  customInput.setAttribute('aria-invalid', String(invalid));
}

function angleUnderPointer(index) {
  return (360 - index * 360 / selected.length) % 360;
}

function renderWheel() {
  count.textContent = selected.length;
  wheelEmpty.hidden = selected.length > 0;
  hub.hidden = selected.length === 0;
  pointer.hidden = selected.length === 0;
  disc.replaceChildren();
  disc.style.background = '';
  if (selected.length) {
    const step = 360 / selected.length;
    const stops = selected.map((menu, index) => {
      const start = index * step;
      const slot = index % palette.length;
      const color = index > 0 && index === selected.length - 1 && slot === 0 ? palette[1] : palette[slot];
      return `var(--slot-${color}) ${start}deg ${start + step}deg`;
    });
    disc.style.background = `conic-gradient(from ${-step / 2}deg, ${stops.join(', ')})`;
    selected.forEach((menu, index) => {
      const angle = index * step - 90;
      const radians = angle * Math.PI / 180;
      const label = document.createElement('span');
      label.className = 'wheel-label';
      label.textContent = menu.name;
      label.style.setProperty('--x', `${50 + Math.cos(radians) * 31}%`);
      label.style.setProperty('--y', `${50 + Math.sin(radians) * 31}%`);
      disc.append(label);
    });
  }
  rotation = 0;
  disc.style.transform = `rotate(${rotation}deg)`;
  orientWheelLabels();
  renderSelected();
  updateMenuOptions();
  renderStatus();
}

function orientWheelLabels() {
  Array.from(disc.children).forEach((label, index) => {
    const angle = index * 360 / selected.length - 90;
    const orientation = ((angle + rotation + 90) % 360 + 360) % 360;
    label.style.setProperty('--angle', `${orientation > 180 ? angle - 180 : angle}deg`);
  });
}

function renderStatus() {
  const disabled = String(spinning || selected.length === 0);
  spin.setAttribute('aria-disabled', disabled);
  reset.setAttribute('aria-disabled', disabled);
  spinText.textContent = spinning ? '돌리는 중…' : winner ? '다시 돌리기' : '룰렛 돌리기';
  if (spinning) {
    result.textContent = '메뉴를 뽑고 있어요.';
  } else if (winner) {
    const name = document.createElement('strong');
    name.textContent = winner.name;
    result.replaceChildren('오늘의 메뉴 · ', name);
  } else {
    result.textContent = '';
  }
}

moreButton.addEventListener('click', () => {
  const firstNewOption = matchingOptions()[visibleCount];
  visibleCount += pageSize;
  renderCatalog();
  firstNewOption?.button.focus();
});

bulkAdd.addEventListener('click', () => {
  if (spinning) return;
  const candidates = remainingMatches();
  const amount = Math.min(candidates.length, maxCandidates - selected.length);
  if (amount === 0) return;
  if (amount < candidates.length) {
    for (let index = 0; index < amount; index++) {
      const random = index + Math.floor(Math.random() * (candidates.length - index));
      [candidates[index], candidates[random]] = [candidates[random], candidates[index]];
    }
  }
  setSelected([...selected, ...candidates.slice(0, amount)]);
});

customInput.addEventListener('input', () => setCustomMessage(''));
customForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (spinning) return;
  if (selected.length >= maxCandidates) {
    setCustomMessage('12개를 담았어요. 하나를 빼면 더 담을 수 있어요.');
    return;
  }
  const name = cleanName(customInput.value);
  if (!name || name.length > customInput.maxLength) {
    setCustomMessage('메뉴 이름을 1~40자로 입력해 주세요.', true);
    customInput.focus();
    return;
  }
  const menu = menuFromName(name);
  const key = nameKey(menu.name);
  if (selected.some((menu) => nameKey(menu.name) === key)) {
    setCustomMessage(`${menu.name} 메뉴가 이미 룰렛에 있어요.`, true);
    customInput.focus();
    return;
  }
  toggleMenu(menu);
  customInput.value = '';
  customInput.focus();
});

reset.addEventListener('click', () => {
  if (spinning || selected.length === 0) return;
  customForm.reset();
  setSelected([]);
});

spin.addEventListener('click', async () => {
  if (spinning || selected.length === 0) return;
  const index = Math.floor(Math.random() * selected.length);
  const target = angleUnderPointer(index);
  const distance = (target - rotation % 360 + 360) % 360;
  const finalRotation = rotation + 4 * 360 + distance;
  spinning = true;
  updateMenuOptions();
  renderStatus();

  if (!reducedMotion.matches) {
    const animation = disc.animate(
      [{ transform: `rotate(${rotation}deg)` }, { transform: `rotate(${finalRotation}deg)` }],
      { duration: 2200, easing: 'cubic-bezier(.13, .62, .17, 1)', fill: 'forwards' }
    );
    await animation.finished;
    disc.style.transform = `rotate(${target}deg)`;
    animation.cancel();
  } else {
    disc.style.transform = `rotate(${target}deg)`;
  }

  winner = selected[index];
  rotation = target;
  orientWheelLabels();
  spinning = false;
  updateMenuOptions();
  renderStatus();
});

renderCatalog();
renderWheel();
