export async function api(path, data, method = data === undefined ? 'GET' : 'POST') {
  const options = { method };
  if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch(`/api${path}`, options);
  if (response.status === 204) return;
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.message);
    error.code = body.code;
    error.status = response.status;
    throw error;
  }
  return body;
}
