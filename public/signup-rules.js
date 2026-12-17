function signupRule(label, minLength, maxLength, characters, guidance) {
  const range = `${minLength}~${maxLength}자`;
  const hint = `${guidance} ${range}`;
  const pattern = new RegExp(`^${characters}{${minLength},${maxLength}}$`, 'u');
  return { minLength, maxLength, pattern, hint, message: `${label} 입력 조건을 확인해 주세요. (${hint})` };
}

export const signupRules = {
  username: signupRule('아이디', 6, 16, '[A-Za-z0-9]', '영문·숫자만'),
  password: signupRule(
    '비밀번호', 6, 16, '(?=.*[A-Za-z])(?=.*[0-9])(?=.*[^A-Za-z0-9])[\\x21-\\x7E]', '영문·숫자·특수문자 각각 1자 이상,',
  ),
  displayName: signupRule(
    '닉네임', 2, 8, '(?:[A-Za-z0-9]|(?=\\p{Script=Hangul})\\p{Letter})', '한글·영문·숫자만',
  ),
};
