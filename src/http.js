import express from 'express';

export const readJson = express.json({ limit: '16kb' });

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function textField(value, label, max, { optional = false } = {}) {
  if (optional && value === undefined) return '';

  const trimmed = typeof value === 'string' ? value.trim() : null;
  if (trimmed === null || trimmed.length > max || (!optional && trimmed.length === 0)) {
    const range = optional ? `${max}자 이하` : `1~${max}자`;
    throw new ApiError(400, 'INVALID_INPUT', `${label} 항목을 ${range}로 입력해 주세요.`);
  }
  return trimmed;
}

export function resourceId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new ApiError(400, 'INVALID_INPUT', '올바른 번호를 입력해 주세요.');
  }
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) {
    throw new ApiError(400, 'INVALID_INPUT', '올바른 번호를 입력해 주세요.');
  }
  return id;
}

export function sendApiError(error, _req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof ApiError) {
    return res.status(error.status).json({ code: error.code, message: error.message });
  }
  if (error instanceof URIError || [400, 413, 415].includes(error.status)) {
    const status = error instanceof URIError ? 400 : error.status;
    return res.status(status).json({ code: 'INVALID_REQUEST', message: '요청 형식이나 크기를 확인해 주세요.' });
  }
  console.error(error);
  return res.status(500).json({ code: 'INTERNAL_ERROR', message: '요청을 처리하지 못했습니다.' });
}
