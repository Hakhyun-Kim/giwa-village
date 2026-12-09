import { useState } from "react";
import { useStore } from "../state/store";
import { sendGiftTx, shortAddress } from "../wallet/wallet";
import { demoGift } from "../demo/demo";
import { giwaSepolia } from "../config/giwa";
import { txErrorText } from "../net/txError";
import { parseEthInput } from "../chain/ethAmount";

const PRESETS = ["0.001", "0.005", "0.01"];

export default function GiftDialog() {
  const targetId = useStore((s) => s.giftTarget);
  const target = useStore((s) => (targetId ? s.players[targetId] : null));
  const walletAddress = useStore((s) => s.walletAddress);
  const [amount, setAmount] = useState("0.005");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ tx: string } | null>(null);

  if (!targetId || !target) return null;

  function close() {
    useStore.getState().setGiftTarget(null);
    setBusy(false);
    setError(null);
    setDone(null);
    setAmount("0.005");
  }

  const amountOk = parseEthInput(amount).error === undefined;

  async function onSend() {
    if (busy || !targetId || !target) return;
    const value = parseEthInput(amount);
    if (value.error) {
      setError(value.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { tx, amountEth } = await sendGiftTx(target.address, amount.trim());
      demoGift(targetId, amountEth, tx);
      useStore.getState().addFeed({
        kind: "gift",
        fromName: useStore.getState().selfName || "나",
        toName: target.name,
        amountEth,
        tx,
        at: Date.now(),
      });
      setDone({ tx });
    } catch (err) {
      setError(txErrorText(err, 120));
    } finally {
      setBusy(false);
    }
  }

  const explorer = giwaSepolia.blockExplorers.default.url;

  return (
    <div className="gift-overlay" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label="선물 보내기" className="gift-modal" onClick={(e) => e.stopPropagation()}>
        {done ? (
          <>
            <div className="gift-emoji">🎁</div>
            <div className="gift-title">선물 전송 완료!</div>
            <div className="gift-sub">
              {shortAddress(target.address)} 님에게 {amount} ETH
            </div>
            <a
              className="gift-txlink"
              href={`${explorer}/tx/${done.tx}`}
              target="_blank"
              rel="noreferrer"
            >
              트랜잭션 보기 ↗
            </a>
            <button className="gift-btn primary" onClick={close}>
              닫기
            </button>
          </>
        ) : (
          <>
            <div className="gift-emoji">🎁</div>
            <div className="gift-title">{target.name} 님에게 선물</div>
            {/* 보내기 전에는 전체 주소 — 앞 6자 · 뒤 4자만 맞춘 위장 주소에 속지 않게(주소 위장 공격이 맞추는 곳이 바로 그 앞뒤다) */}
            <div className="gift-sub gift-addr">{target.address}</div>

            <div className="gift-presets">
              {PRESETS.map((p) => (
                <button
                  key={p}
                  className={`gift-chip ${amount === p ? "on" : ""}`}
                  onClick={() => setAmount(p)}
                  disabled={busy}
                >
                  {p}
                </button>
              ))}
            </div>
            <div className="gift-input-row">
              <input
                className="gift-input"
                aria-label="선물할 금액 (ETH)"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={busy}
              />
              <span className="gift-unit">ETH</span>
            </div>

            {!walletAddress && (
              <div className="gift-warn">먼저 지갑을 연결해야 선물할 수 있습니다.</div>
            )}
            {error && <div className="gift-warn">{error}</div>}

            <div className="gift-actions">
              <button className="gift-btn" onClick={close} disabled={busy}>
                취소
              </button>
              <button
                className="gift-btn primary"
                onClick={onSend}
                disabled={busy || !walletAddress || amountOk === false}
              >
                {/* 칸이 비었거나 "1e-3" 처럼 틀리면 " ETH 선물" · "1e-3 ETH 선물" 같은 단추가 되지 않게 */}
                {busy ? "전송 중…" : amountOk ? `${amount.trim()} ETH 선물` : "금액을 적어 주세요"}
              </button>
            </div>
            <div className="gift-note">GIWA Sepolia에서 실제 전송됩니다 (테스트넷)</div>
          </>
        )}
      </div>
    </div>
  );
}
