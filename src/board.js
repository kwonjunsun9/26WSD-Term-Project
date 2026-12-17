import { Router } from 'express';
import { withReadTransaction, withWriteTransaction } from './db.js';
import { ApiError, readJson, resourceId, textField } from './http.js';

const fields = `
  id, author_id AS authorId, (SELECT display_name FROM users WHERE users.id = author_id) AS authorName,
  body, created_at AS createdAt, updated_at AS updatedAt
`;

function requireAuthor(row, userId) {
  if (row.authorId !== userId) {
    throw new ApiError(403, 'AUTHOR_REQUIRED', '작성자만 수정하거나 삭제할 수 있습니다.');
  }
}

export function createBoardRouter(db) {
  const router = Router({ mergeParams: true });

  function board(transaction, handler, status = 200) {
    return (req, res) => {
      res.status(status).json(transaction(db, () => handler(req)));
    };
  }

  function findPost(req) {
    const post = db.prepare(`SELECT title, ${fields} FROM posts WHERE team_id = ? AND id = ?`)
      .get(req.team.id, resourceId(req.params.postId));
    if (!post) throw new ApiError(404, 'POST_NOT_FOUND', '게시글을 찾을 수 없습니다.');
    return post;
  }

  function ownComment(req) {
    const comment = db.prepare('SELECT id, author_id AS authorId FROM comments WHERE team_id = ? AND id = ?')
      .get(req.team.id, resourceId(req.params.commentId));
    if (!comment) throw new ApiError(404, 'COMMENT_NOT_FOUND', '댓글을 찾을 수 없습니다.');
    requireAuthor(comment, req.user.id);
    return comment;
  }

  router.get('/', board(withReadTransaction, (req) => {
    const posts = db.prepare(`
      SELECT title, ${fields},
        (SELECT COUNT(*) FROM comments c WHERE c.team_id = posts.team_id AND c.post_id = posts.id) AS commentCount
      FROM posts WHERE team_id = ? ORDER BY id DESC
    `).all(req.team.id);
    return { posts };
  }));

  router.get('/:postId', board(withReadTransaction, (req) => {
    const post = findPost(req);
    const comments = db.prepare(`
      SELECT ${fields} FROM comments WHERE team_id = ? AND post_id = ? ORDER BY id
    `).all(req.team.id, post.id);
    return { post, comments };
  }));

  router.post('/', readJson, board(withWriteTransaction, (req) => {
    const title = textField(req.body?.title, '제목', 32);
    const body = textField(req.body?.body, '본문', 2000);
    const post = db.prepare(`
      INSERT INTO posts (team_id, author_id, title, body)
      VALUES (?, ?, ?, ?) RETURNING title, ${fields}
    `).get(req.team.id, req.user.id, title, body);
    return { post };
  }, 201));

  router.patch('/:postId', readJson, board(withWriteTransaction, (req) => {
    const current = findPost(req);
    requireAuthor(current, req.user.id);
    if (req.body?.title === undefined && req.body?.body === undefined) {
      throw new ApiError(400, 'INVALID_INPUT', '수정할 제목이나 본문을 입력해 주세요.');
    }
    const title = req.body.title === undefined ? current.title : textField(req.body.title, '제목', 32);
    const body = req.body.body === undefined ? current.body : textField(req.body.body, '본문', 2000);
    const post = db.prepare(`
      UPDATE posts SET title = ?, body = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? RETURNING title, ${fields}
    `).get(title, body, current.id);
    return { post };
  }));

  router.delete('/:postId', board(withWriteTransaction, (req) => {
    const post = findPost(req);
    requireAuthor(post, req.user.id);
    db.prepare('DELETE FROM posts WHERE id = ?').run(post.id);
  }, 204));

  router.post('/:postId/comments', readJson, board(withWriteTransaction, (req) => {
    const post = findPost(req);
    const body = textField(req.body?.body, '댓글', 500);
    const comment = db.prepare(`
      INSERT INTO comments (team_id, post_id, author_id, body)
      VALUES (?, ?, ?, ?) RETURNING ${fields}
    `).get(req.team.id, post.id, req.user.id, body);
    return { comment };
  }, 201));

  router.patch('/comments/:commentId', readJson, board(withWriteTransaction, (req) => {
    const current = ownComment(req);
    const body = textField(req.body?.body, '댓글', 500);
    const comment = db.prepare(`
      UPDATE comments SET body = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? RETURNING ${fields}
    `).get(body, current.id);
    return { comment };
  }));

  router.delete('/comments/:commentId', board(withWriteTransaction, (req) => {
    db.prepare('DELETE FROM comments WHERE id = ?').run(ownComment(req).id);
  }, 204));

  return router;
}
