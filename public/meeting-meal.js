import { api } from './api.js';

const refreshMs = 5000;

// Turns the food picker into the meal window of one meeting: every member proposes one menu
// and the leader or the creator of the meeting closes the round and spins the roulette.
export async function setupMeal(meetingPath, { root, menuFromName, setSelected, spinWheel, isSpinning, showToast }) {
  const path = `${meetingPath}/meal`;
  const find = (selector) => root.querySelector(selector);
  const back = find('.back-link');
  back.className = 'back-link';
  back.href = meetingPath;
  back.removeAttribute('aria-label');
  back.textContent = '‹ 약속으로';
  const [{ meeting, members, canManage }, first] = await Promise.all([api(meetingPath), api(path)]);
  const userId = (await api('/me')).user.id;
  const ordered = members.toSorted((a, b) => (b.id === userId) - (a.id === userId));
  let { meal } = first;
  let pending = null;
  // A member who already submitted is choosing another menu.
  let editing = false;
  let busy = false;

  const list = find('.selected-list');
  const result = find('.wheel-result');
  const spin = find('.spin-button');

  function button(className, text) {
    const node = document.createElement('button');
    Object.assign(node, { type: 'button', className, textContent: text });
    return node;
  }

  function openDialog(className, titleId) {
    const dialog = document.createElement('dialog');
    dialog.className = `picker-popup ${className}`;
    dialog.setAttribute('aria-labelledby', titleId);
    root.append(dialog);
    return dialog;
  }

  function confirmMeal(title, note, accept) {
    const dialog = openDialog('meal-confirm', 'meal-question');
    dialog.innerHTML = `<h2 id="meal-question">${title}</h2>${note && `<p>${note}</p>`}
      <form method="dialog"><button value="yes">예</button><button value="no">아니오</button></form>`;
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (dialog.returnValue === 'yes') accept();
    });
    dialog.showModal();
  }

  const proposalsOf = (id) => meal.candidates.filter(({ submittedBy }) => submittedBy === id);
  const ownMenu = () => {
    const [own] = proposalsOf(userId);
    return own ? menuFromName(own.name) : null;
  };
  const changed = () => pending?.name !== ownMenu()?.name;
  const submitted = () => proposalsOf(userId).length > 0 || meal.skippedUserIds.includes(userId);
  const collecting = () => meal.state === 'COLLECTING';

  function update(next) {
    meal = next;
    if (editing && (!collecting() || !submitted() || !meal.canPropose)) {
      editing = false;
      pending = null;
    }
    if (!collecting() || !meal.canPropose || (submitted() && !editing)) pending = null;
    setSelected(meal.candidates.map(({ name }) => menuFromName(name)));
  }

  // Runs one request at a time and shows the latest state, also after a conflict.
  async function run([action, data = {}, method]) {
    if (busy || isSpinning()) return false;
    busy = true;
    renderStatus();
    let message = '';
    try {
      await api(`${path}/${action}`, data, method);
    } catch (error) {
      if (error.code === 'AUTH_REQUIRED') location.replace('/login');
      message = error.code ? error.message : '요청을 처리할 수 없습니다. 다시 시도해 주세요.';
    }
    try {
      update((await api(path)).meal);
    } catch {
      message ||= '최신 내용을 불러오지 못했습니다. 새로고침해 주세요.';
    } finally {
      busy = false;
      renderStatus();
      renderProposals();
    }
    if (message) showToast(message);
    return !message;
  }

  function setEditing(value) {
    if (busy || isSpinning()) return;
    editing = value;
    // The submitted menu stays picked until the member removes it or chooses another one.
    pending = editing ? ownMenu() : null;
    update(meal);
    edit.focus();
  }

  function choose(menu) {
    if (busy || isSpinning() || !collecting()) return false;
    if (!meal.canPropose) {
      showToast('약속에 참여하는 팀원만 메뉴를 제안할 수 있습니다.');
      return false;
    }
    if (submitted() && !editing) {
      showToast('메뉴를 바꾸려면 메뉴 수정 버튼을 눌러 주세요.');
      return false;
    }
    pending = pending?.name === menu.name ? null : menu;
    setSelected(meal.candidates.map(({ name }) => menuFromName(name)));
    return true;
  }

  function renderProposals() {
    const open = collecting();
    submit.disabled = busy || !open || !meal.canPropose || (editing ? !changed() : submitted());
    submit.textContent = editing ? '수정하기' : submitted() ? '제출 완료' : '제출하기';
    edit.hidden = !open || !submitted() || !meal.canPropose;
    edit.disabled = busy;
    edit.textContent = editing ? '취소하기' : '메뉴 수정';
    list.setAttribute('role', 'list');
    list.hidden = false;
    find('.selected-empty').hidden = true;
    list.replaceChildren(...ordered.map(({ id, displayName }) => {
      const mine = id === userId;
      const names = mine && editing ? [] : proposalsOf(id).map(({ name }) => name);
      const row = document.createElement('div');
      row.setAttribute('role', 'listitem');
      const owner = document.createElement('span');
      owner.textContent = mine ? `${displayName} (나)` : displayName;
      const choosing = mine && open && meal.canPropose && (editing || !submitted());
      row.append(owner, ...names.map((name) => {
        const menu = document.createElement('b');
        menu.className = 'selected-chip';
        menu.textContent = name;
        return menu;
      }));
      if (choosing && pending) {
        const remove = button('selected-chip', '');
        const name = document.createElement('b');
        name.className = 'menu-name';
        name.textContent = pending.name;
        const mark = document.createElement('i');
        mark.className = 'chip-remove';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = '×';
        remove.append(name, mark);
        remove.setAttribute('aria-label', `${pending.name} 빼기`);
        remove.addEventListener('click', () => {
          choose(pending);
          submit.focus();
        });
        row.append(remove);
      } else if (!names.length) {
        const empty = document.createElement('b');
        empty.className = 'empty-proposal';
        empty.textContent = meal.attendeeIds && !meal.attendeeIds.includes(id) ? '불참'
          : choosing ? '메뉴를 선택해 주세요' : meal.skippedUserIds.includes(id) ? '메뉴 없음' : '미제출';
        row.append(empty);
      }
      return row;
    }));
  }

  function renderStatus() {
    const open = collecting();
    // The manager closes the round with the same button that spins the roulette afterwards.
    spin.querySelector('span').textContent = canManage && open ? '접수 마감' : '룰렛 돌리기';
    spin.classList.toggle('closes-round', canManage && open);
    spin.disabled = busy || !canManage || !meal.candidates.length;
    spin.setAttribute('aria-disabled', String(spin.disabled));
    round.disabled = busy;
    round.hidden = !canManage || open;
    if (meal.result) {
      const name = document.createElement('strong');
      name.textContent = meal.result.name;
      result.replaceChildren('오늘의 메뉴는 ', name, ' 입니다!');
      if (canManage && !meal.candidates.length) result.append(' 다시 돌리려면 메뉴를 다시 접수해 주세요.');
    } else if (!open && !meal.candidates.length) {
      result.textContent = canManage ? '참석자의 메뉴가 없어요. 다시 접수해 주세요.' : '참석자의 메뉴가 없어요.';
    } else if (!open) {
      result.textContent = '메뉴 접수가 마감됐어요.';
    } else if (editing) {
      result.textContent = !changed() ? '바꿀 메뉴를 선택해 주세요.'
        : pending ? '수정하기를 누르면 메뉴가 바뀌어요.' : '수정하기를 누르면 메뉴 없음으로 바뀌어요.';
    } else if (pending) {
      result.textContent = '제출하기를 누르면 룰렛에 추가돼요.';
    } else if (!meal.canPropose) {
      result.textContent = '약속에 참여하는 팀원만 메뉴를 제안할 수 있습니다.';
    } else {
      result.textContent = canManage ? meal.candidates.length ? '' : '메뉴가 하나 이상 있어야 마감할 수 있어요.'
        : '팀장이나 약속을 만든 팀원만 룰렛을 돌릴 수 있어요.';
    }
    find('.candidate-panel').inert = !open;
  }

  // The server picks and saves the winner; the wheel only turns to it.
  function showDraw() {
    find('.result-dialog').close();
    round.disabled = true;
    return spinWheel(meal.candidates.findIndex(({ id }) => id === meal.result.candidateId));
  }

  async function startSpin() {
    if (!canManage || !meal.candidates.length || isSpinning()) return;
    if (collecting()) {
      const unsaved = editing ? changed() && '수정 중인 메뉴는 저장되지 않습니다.' : pending && '선택한 메뉴는 제출되지 않습니다.';
      confirmMeal('접수 마감하시겠습니까?', unsaved || '', () => run(['close']));
      return;
    }
    if (!await run([meal.state === 'FINALIZED' ? 'reroll' : 'finalize-random']) || !meal.result) return;
    await showDraw();
  }

  root.classList.add('team-picker');
  find('.wheel-panel').setAttribute('aria-label', '팀 룰렛');
  const title = document.createElement('b');
  title.className = 'picker-team-name';
  title.textContent = meeting.title;
  find('h1').firstChild.textContent = '우리 팀 뭐 먹지';
  find('.selected-heading').prepend(title);
  const edit = button('edit-menu', '메뉴 수정');
  edit.hidden = true;
  edit.addEventListener('click', () => setEditing(!editing));
  find('.selected-summary').replaceWith(edit);
  list.removeAttribute('aria-labelledby');
  list.setAttribute('aria-label', '팀원별 메뉴');
  find('.selected-clear').hidden = true;
  find('.reset-button').hidden = true;
  find('.result-reroll').hidden = !canManage;

  const submit = button('submit-proposal', '제출하기');
  submit.setAttribute('aria-haspopup', 'dialog');
  submit.addEventListener('click', () => {
    if (editing && !pending) {
      confirmMeal('메뉴 없음으로 바꾸시겠습니까?', '접수 마감 전까지 수정할 수 있습니다.', async () => {
        const [own] = proposalsOf(userId);
        if (own && await run([`candidates/${own.id}`, {}, 'DELETE'])) setEditing(false);
      });
      return;
    }
    if (editing) {
      confirmMeal('메뉴를 수정하시겠습니까?', '', async () => {
        if (!pending) return;
        const [own] = proposalsOf(userId);
        const data = { name: pending.name };
        if (await run(own ? [`candidates/${own.id}`, data, 'PATCH'] : ['candidates', data])) setEditing(false);
      });
      return;
    }
    confirmMeal(
      pending ? '제출하시겠습니까?' : '메뉴 없이 제출하시겠습니까?',
      '접수 마감 전까지 수정할 수 있습니다.',
      () => run(pending ? ['candidates', { name: pending.name }] : ['skip']),
    );
  });
  spin.after(submit);

  const round = button('reset-button new-round', '다시 접수');
  round.setAttribute('aria-haspopup', 'dialog');
  round.addEventListener('click', () => {
    if (isSpinning()) return;
    confirmMeal('다시 접수하시겠습니까?', '제출한 메뉴와 결과가 모두 지워집니다.', () => run(['reopen']));
  });
  if (canManage) find('.wheel-panel').prepend(round);

  // Shows what the other members did, including a spin. An unchanged state must not reset the wheel.
  setInterval(async () => {
    if (document.hidden || busy || isSpinning()) return;
    const before = meal;
    const latest = await api(path).catch(() => null);
    // An answer that is older than a change made here is dropped.
    if (!latest || meal !== before || busy || isSpinning() || JSON.stringify(latest.meal) === JSON.stringify(meal)) return;
    const drawn = latest.meal.result && JSON.stringify(latest.meal.result) !== JSON.stringify(meal.result);
    update(latest.meal);
    if (drawn) showDraw();
  }, refreshMs);

  document.title = `${meeting.title} 식사 메뉴 | DO Eat`;
  return {
    menus: meal.candidates.map(({ name }) => menuFromName(name)),
    // Menus of other members stay free to pick, because members may propose the same one.
    isPicked: (menu) => pending?.name === menu.name
      || (!editing && proposalsOf(userId).some(({ name }) => menuFromName(name).name === menu.name)),
    pickedText() {
      const own = pending ?? (editing ? null : ownMenu());
      return own ? `내 메뉴: ${own.name}` : '내 메뉴 없음';
    },
    choose, renderProposals, renderStatus, startSpin,
  };
}
