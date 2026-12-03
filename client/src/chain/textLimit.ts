// 체인에 적는 이름의 길이를 체인이 세는 대로(UTF-8 바이트) 센다 — 브라우저를 모르는 순수 모듈이라 npm test 가 그대로 불러 본다.
// 칸의 maxLength 는 글자(UTF-16)를 센다. 그런데 컨트랙트는 bytes(name).length 를 본다 — 한글은 한 자에 3바이트,
// 이모지는 4바이트다. 그래서 문양 이름 13자 이상(36바이트 한도)이 칸은 통과하고 체인에서 되돌려졌다(가스만 듦).
// 길드 이름 · 노점 이름도 이모지를 섞으면 같은 일이 났다. 한도는 컨트랙트의 require 와 같은 수다.
export const NAME_BYTES = { guild: 36, stall: 60, design: 36 } as const;

export const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/** 한도 안이면 null, 넘으면 사람 말 한 줄 (한글로 몇 자까지인지 함께) */
export function nameLengthError(text: string, maxBytes: number): string | null {
  const used = utf8Length(text.trim());
  if (used <= maxBytes) return null;
  return `이름이 너무 깁니다 — 한글은 ${Math.floor(maxBytes / 3)}자, 영문은 ${maxBytes}자까지 됩니다.`;
}
