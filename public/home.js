const status = document.querySelector('#connection-status');
const accountLink = document.querySelector('#account-link');

fetch('/api/me').then((response) => {
  if (response.ok) {
    accountLink.href = '/teams';
    accountLink.textContent = '내 팀';
  }
}).catch(() => {});

try {
  const response = await fetch('/api/health');
  const body = await response.json();
  if (!response.ok || body.status !== 'ok') {
    throw new Error('서비스 연결 확인 실패');
  }
  status.textContent = '서버와 데이터베이스가 연결되었습니다.';
} catch {
  status.textContent = '서비스에 연결할 수 없습니다. 잠시 후 새로고침해 주세요.';
}
