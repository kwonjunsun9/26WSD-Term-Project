import { api } from './api.js';

const hourMs = 60 * 60 * 1000;
const bubbleIcon = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M7 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-7l-5 4z"/></svg>`;
const emptyArt = `<svg class="board-art" width="96" height="84" viewBox="0 0 96 84" aria-hidden="true">
  <rect class="art-back" x="13" y="12" width="54" height="64" rx="10" transform="rotate(-12 40 44)"/>
  <rect class="art-page" x="24" y="6" width="54" height="66" rx="10"/>
  <path class="art-text" d="M37 23h20M37 34h28M37 45h16"/>
  <circle class="art-dot" cx="73" cy="62" r="16"/><path class="art-plus" d="M66 62h14M73 55v14"/></svg>`;

function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

// Only for the constant icons above, never for user text.
function svg(markup) {
  const template = document.createElement('template');
  template.innerHTML = markup;
  return template.content;
}

function button(label, className, onClick) {
  const node = element('button', className, label);
  node.type = onClick ? 'button' : 'submit';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

function alertLine() {
  const line = element('p', 'error');
  line.setAttribute('role', 'alert');
  line.hidden = true;
  return line;
}

// Times are always shown in Korean time, whatever the device time zone is.
function timeLabel(value) {
  const date = new Date(Date.parse(value) + 9 * hourMs);
  const node = element('time', '', `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${date.toISOString().slice(11, 16)}`);
  node.dateTime = value;
  return node;
}

function isEdited({ createdAt, updatedAt }) {
  return updatedAt !== createdAt;
}

function openDialog(panel, title, ...content) {
  const heading = element('h2', '', title);
  heading.id = 'board-dialog-heading';
  const close = element('button', 'dialog-x', '×');
  close.setAttribute('aria-label', '닫기');
  const closeForm = element('form', '', close);
  closeForm.method = 'dialog';
  const dialog = element('dialog', 'board-dialog',
    element('div', 'dialog-title-row', heading, closeForm), ...content);
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.addEventListener('close', () => dialog.remove());
  panel.append(dialog);
  dialog.showModal();
  return dialog;
}

export async function setupBoard(panel, context) {
  const path = `${context.path}/posts`;
  const notice = alertLine();
  const content = element('div');
  let view = 0;
  let busy = false;
  let draft = '';

  function author({ authorId, authorName }) {
    const member = context.members.find(({ id }) => id === authorId);
    const nodes = [element('b', '', member?.displayName ?? authorName ?? '알 수 없음')];
    if (member) {
      const chip = element('span', 'role-chip', member.role === 'LEADER' ? '팀장' : '팀원');
      chip.dataset.role = member.role;
      nodes.push(chip);
    }
    return nodes;
  }

  function showNotice(message) {
    notice.textContent = message;
    notice.hidden = !message;
  }

  // A slow response never replaces a view that was opened after it.
  async function show(load, render, message = '') {
    const current = ++view;
    try {
      const data = await load();
      if (current !== view) return;
      content.replaceChildren(...render(data));
      document.title = `${content.querySelector('h1').textContent} | DO Eat`;
      showNotice(message);
    } catch (error) {
      if (current === view) await recover(error, notice);
    }
  }

  async function recover(error, errorLine) {
    if (error.code === 'POST_NOT_FOUND') {
      panel.querySelector('dialog')?.close();
      leavePost();
      await showList(`${error.message} 최신 목록으로 새로고침했습니다.`);
    } else if (error.code === 'COMMENT_NOT_FOUND') {
      panel.querySelector('dialog')?.close();
      await showPost(content.querySelector('article').dataset.post, {
        message: `${error.message} 최신 내용으로 새로고침했습니다.`, focus: '#board-comments',
      });
    } else {
      context.showError(errorLine, error);
    }
  }

  // The open post is kept in the address, so reloading and the back button work.
  function setAddress(id) {
    const hash = id ? `#post-${id}` : '';
    if (location.hash !== hash) history.pushState(null, '', hash || location.pathname);
  }

  // The address of a deleted post must not stay in the history.
  function leavePost() {
    history.replaceState(null, '', location.pathname);
  }

  function showAddress(focus = true) {
    const id = location.hash.match(/^#post-(\d+)$/)?.[1];
    panel.querySelector('dialog')?.close();
    draft = '';
    return id ? showPost(id, { focus: focus && 'h1' }) : showList('', focus);
  }

  async function showList(message, focus = true) {
    setAddress();
    await show(() => api(path), renderList, message);
    if (focus) content.querySelector('h2')?.focus();
  }

  async function showPost(id, { message, focus = 'h1' } = {}) {
    await show(() => api(`${path}/${id}`), renderPost, message);
    if (focus) content.querySelector(focus)?.focus({ preventScroll: focus !== 'h1' });
  }

  function openPost(id) {
    draft = '';
    setAddress(id);
    scrollTo(0, 0);
    return showPost(id);
  }

  // Runs one change at a time. The result is ignored when the user already moved to another view.
  async function change(submit, errorLine, action, done) {
    if (busy) return;
    const current = view;
    const fields = submit.form?.querySelectorAll('input, textarea') ?? [];
    busy = true;
    submit.disabled = true;
    // Text typed while saving would be lost when the saved version is shown.
    for (const field of fields) field.readOnly = true;
    errorLine.hidden = true;
    try {
      const result = await action();
      if (current === view) await done(result);
    } catch (error) {
      if (current === view) await recover(error, errorLine);
    } finally {
      busy = false;
      submit.disabled = false;
      for (const field of fields) field.readOnly = false;
    }
  }

  function heading(tag, className, ...children) {
    const node = element(tag, className, ...children);
    node.tabIndex = -1;
    return node;
  }

  function backLink(label, href, onClick) {
    const link = element('a', 'back-link', label);
    link.href = href;
    if (onClick) {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        onClick();
      });
    }
    return link;
  }

  function renderList({ posts }) {
    const write = button('글쓰기', posts.length ? 'add-button' : '', () => openEditor());
    write.setAttribute('aria-haspopup', 'dialog');
    const head = element('div', 'page-head', backLink('‹ 팀으로', context.path),
      element('div', '', element('h1', '', '게시판'), element('div', 'head-meta', context.team.name)));
    if (!posts.length) {
      return [head, element('div', 'board-empty', svg(emptyArt), heading('h2', '', '아직 게시글이 없습니다.'),
        element('p', '', '팀원들에게 첫 소식을 전해 보세요.'), write)];
    }
    head.append(element('div', 'page-actions', write));
    return [head, heading('h2', 'list-heading board-count-heading', '게시글 ', element('span', '', String(posts.length))),
      element('ul', 'board-list', ...posts.map(renderRow))];
  }

  function renderRow(post) {
    const meta = element('small', '', ...author(post).reverse(), '·', timeLabel(post.createdAt));
    if (isEdited(post)) meta.append('·', '수정됨');
    const open = button('', 'board-row', () => openPost(post.id));
    open.append(element('strong', '', post.title), element('span', 'board-excerpt', post.body), meta,
      element('span', 'board-count', svg(bubbleIcon), `댓글 ${post.commentCount}`));
    return element('li', '', open);
  }

  function openEditor(post) {
    const title = element('input');
    Object.assign(title, { name: 'title', required: true, maxLength: 32, autocomplete: 'off', value: post?.title ?? '' });
    const body = element('textarea');
    Object.assign(body, { name: 'body', required: true, maxLength: 2000, rows: 8, value: post?.body ?? '' });
    const errorLine = alertLine();
    const save = button('저장');
    const form = element('form', '', element('label', '', '제목', title), element('label', '', '본문', body),
      errorLine, element('div', 'dialog-actions', save));
    const dialog = openDialog(panel, post ? '글 수정' : '글쓰기', form);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = { title: title.value.trim(), body: body.value.trim() };
      if (!data.title || !data.body) {
        errorLine.textContent = data.title ? '본문을 1~2000자로 입력해 주세요.' : '제목을 1~32자로 입력해 주세요.';
        errorLine.hidden = false;
        (data.title ? body : title).focus();
        return;
      }
      change(save, errorLine,
        () => (post ? api(`${path}/${post.id}`, data, 'PATCH') : api(path, data)),
        (result) => {
          dialog.close();
          return post ? showPost(post.id) : openPost(result.post.id);
        });
    });
  }

  function confirmDelete({ title, yes, no, url, done }) {
    const errorLine = alertLine();
    const remove = button(yes, 'board-danger', () => change(remove, errorLine,
      () => api(url, undefined, 'DELETE'),
      () => {
        dialog.close();
        return done();
      }));
    const dialog = openDialog(panel, title, errorLine, element('div', 'dialog-actions',
      remove, button(no, 'secondary', () => dialog.close())));
  }

  function renderPost({ post, comments }) {
    const title = heading('h1', '', post.title);
    const times = element('small', '', timeLabel(post.createdAt), ' 작성');
    if (isEdited(post)) times.append(' · ', timeLabel(post.updatedAt), ' 수정');
    const commentsHeading = heading('h3', '', `댓글 ${comments.length}`);
    commentsHeading.id = 'board-comments';
    const jump = button('', 'board-jump', () => commentsHeading.scrollIntoView());
    jump.append(svg(bubbleIcon), `댓글 ${comments.length}`);
    const article = element('article', 'board-post',
      element('div', 'board-title', title, button('목록', '', () => showList())),
      element('div', 'board-info', element('div', '', element('div', 'board-author', ...author(post)), times), jump),
      element('p', 'board-body', post.body));
    article.dataset.post = post.id;

    if (post.authorId === context.userId) {
      article.append(element('div', 'board-actions',
        button('수정', '', () => openEditor(post)),
        button('삭제', 'board-delete', () => confirmDelete({
          title: '게시글을 삭제하시겠습니까?',
          yes: '삭제하기', no: '취소', url: `${path}/${post.id}`, done: () => {
            leavePost();
            return showList();
          },
        }))));
    }

    const composer = commentForm({
      label: '등록', text: draft, onInput: (value) => { draft = value; },
      save: (body) => api(`${path}/${post.id}/comments`, { body }),
      done: () => {
        draft = '';
        return showPost(post.id, { focus: '.board-composer textarea' });
      },
    });
    composer.classList.add('board-composer');
    article.append(element('section', 'board-comments', commentsHeading,
      element('ul', '', ...comments.map((comment) => renderComment(comment, post.id))), composer));
    return [backLink('‹ 이전', location.pathname, () => showList()), article];
  }

  function renderComment(comment, postId) {
    const times = element('small', '', timeLabel(comment.createdAt));
    if (isEdited(comment)) times.append(' · ', timeLabel(comment.updatedAt), ' 수정');
    const row = element('li', '', element('div', 'board-author', author(comment)[0]),
      element('p', '', comment.body), times);
    if (comment.authorId !== context.userId) return row;

    const saved = [...row.childNodes];
    const url = `${path}/comments/${comment.id}`;
    const reload = () => showPost(postId, { focus: '#board-comments' });
    const summary = element('summary', '', '•••');
    summary.setAttribute('aria-label', '내 댓글 관리');
    const menu = element('details', 'board-menu', summary, element('div', '',
      button('수정', '', () => {
        menu.open = false;
        const cancel = () => {
          row.replaceChildren(...saved, menu);
          summary.focus();
        };
        const form = commentForm({
          label: '저장', text: comment.body, cancel,
          save: (body) => api(url, { body }, 'PATCH'), done: reload,
        });
        row.replaceChildren(saved[0], form);
      }),
      button('삭제', 'board-delete', () => {
        menu.open = false;
        confirmDelete({ title: '삭제하시겠습니까?', yes: '예', no: '아니오', url, done: reload });
      })));
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      summary.focus();
    });
    row.append(menu);
    return row;
  }

  function commentForm({ label, text, onInput, cancel, save, done }) {
    const field = element('textarea');
    Object.assign(field, { required: true, maxLength: 500, rows: 2, placeholder: '댓글을 남겨보세요', value: text });
    field.setAttribute('aria-label', cancel ? '댓글 수정' : '댓글');
    const counter = element('small');
    const submit = button(label);
    const errorLine = alertLine();
    const me = context.members.find(({ id }) => id === context.userId);
    const form = element('form', 'board-form', element('b', '', me?.displayName ?? ''), field, counter);
    form.append(submit);
    if (cancel) form.append(button('취소', 'secondary', cancel));
    form.append(errorLine);
    const update = () => {
      counter.textContent = `${field.value.length}/500`;
      submit.disabled = !field.value.trim();
    };
    update();
    field.addEventListener('input', () => {
      update();
      onInput?.(field.value);
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const body = field.value.trim();
      if (!body) {
        errorLine.textContent = '댓글을 1~500자로 입력해 주세요.';
        errorLine.hidden = false;
        return;
      }
      change(submit, errorLine, () => save(body), () => {
        // Cleared first, so a failed reload cannot lead to the same comment twice.
        if (!cancel) {
          field.value = '';
          update();
        }
        return done();
      });
    });
    return form;
  }

  panel.addEventListener('click', ({ target }) => {
    for (const menu of panel.querySelectorAll('.board-menu[open]')) {
      if (!menu.contains(target)) menu.open = false;
    }
  });

  panel.replaceChildren(notice, content);
  addEventListener('popstate', () => showAddress());
  await showAddress(false);
}
