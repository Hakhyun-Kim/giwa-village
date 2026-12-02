// 쿠폰 선물의 받는 주소를 보내기 전에 따진다 — 지갑을 모르는 순수 모듈이라 npm test 가 그대로 불러 본다.
// 전에는 "0x + 40자리" 꼴만 봤다. 그래서 ① 0x000…0 은 단추가 켜져 체인에서 되돌려지고(가스만 듦)
// ② 내 주소로 보내면 쿠폰은 그대로 내 것인데 쿠폰함은 "선물함"으로 적어 숨겼고
// ③ 대소문자 체크섬이 틀린 주소(한 글자 잘못 옮긴 것)는 viem 의 영어 오류로 끝났다.
import { getAddress, isAddress } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000";

/** 문제가 없으면 null, 있으면 사람 말 한 줄 */
export function recipientError(text: string, self?: string | null): string | null {
  const to = text.trim();
  if (!to) return "받는 지갑 주소를 적어 주세요.";
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) return "주소는 0x 로 시작하는 40자리입니다.";
  if (!isAddress(to)) return "주소의 대소문자가 맞지 않습니다 — 받는 사람의 주소를 복사해 그대로 붙여 넣어 주세요.";
  if (to.toLowerCase() === ZERO) return "0x000…0 주소로는 보낼 수 없습니다.";
  if (self && getAddress(to) === getAddress(self)) return "내 지갑으로는 선물할 수 없습니다.";
  return null;
}
