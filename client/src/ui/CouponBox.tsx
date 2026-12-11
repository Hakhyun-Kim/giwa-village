import { useEffect, useState } from "react";
import { useStore } from "../state/store";
import { loadCoupons, updateCoupon } from "../state/coupons";
import { confirmPurchase, disputePurchase, redeemCoupon } from "../wallet/wallet";
import {
  giftCoupon,
  fetchReceivedCoupons,
  type ReceivedCoupon,
} from "../chain/village";
import { giwaSepolia } from "../config/giwa";
import { txErrorText } from "../net/txError";
import { recipientError } from "../chain/recipient";

export default function CouponBox() {
  const open = useStore((s) => s.couponsOpen);
  const walletAddress = useStore((s) => s.walletAddress);
  useStore((s) => s.couponsVersion); // refresh on new purchase
  const [busyTx, setBusyTx] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [received, setReceived] = useState<ReceivedCoupon[] | null>(null);
  const [giftFor, setGiftFor] = useState<string | null>(null);
  const [giftAddr, setGiftAddr] = useState("");

  // 받은 쿠폰은 체인 스캔으로 복원 (선물은 localStorage를 거치지 않는다)
  useEffect(() => {
    if (!open || !walletAddress) return;
    setReceived(null);
    void fetchReceivedCoupons(walletAddress)
      .then(setReceived)
      .catch(() => setReceived([]));
  }, [open, walletAddress]);

  if (!open) return null;
  const coupons = walletAddress ? loadCoupons(walletAddress) : [];
  const close = () => {
    useStore.getState().setCouponsOpen(false);
    setError(null);
  };
  const explorer = giwaSepolia.blockExplorers.default.url;

  async function onDispute(tx: string, purchaseId: number) {
    if (busyTx || !walletAddress) return;
    if (!confirm("분쟁을 신고할까요? 판매자가 대금을 받아 갈 수 있는 때가 7일 뒤로 늦춰져 협의할 시간이 생깁니다. 그동안 판매자는 환불할 수 있습니다.")) return;
    setBusyTx(tx);
    setError(null);
    try {
      await disputePurchase(purchaseId);
      updateCoupon(walletAddress, tx, { disputed: true });
      useStore.getState().bumpCoupons();
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusyTx(null);
    }
  }

  async function onRedeem(tx: string, tokenId: string) {
    if (busyTx || !walletAddress) return;
    if (!confirm("쿠폰을 사용할까요? 토큰이 소각되고 온체인 사용 증빙이 남습니다.")) return;
    setBusyTx(tx);
    setError(null);
    try {
      const usedTx = await redeemCoupon(tokenId);
      updateCoupon(walletAddress, tx, { usedTx });
      useStore.getState().bumpCoupons();
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusyTx(null);
    }
  }

  async function onGift(tx: string, tokenId: string) {
    if (busyTx || !walletAddress) return;
    const to = giftAddr.trim();
    const bad = recipientError(to, walletAddress);
    if (bad) {
      setError(bad);
      return;
    }
    // 받는 주소는 손으로 붙여 넣은 것이고 보낸 쿠폰은 되돌릴 수 없다 — 보내기 전에 주소를 한 번 보여 주고 묻는다.
    if (!confirm(`쿠폰 1장을 ${to.slice(0, 6)}…${to.slice(-4)} 지갑으로 보낼까요? 보낸 쿠폰은 되돌릴 수 없습니다.`)) return;
    setBusyTx(tx);
    setError(null);
    try {
      const giftedTx = await giftCoupon(to, tokenId);
      updateCoupon(walletAddress, tx, { giftedTx });
      setGiftFor(null);
      setGiftAddr("");
      useStore.getState().bumpCoupons();
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusyTx(null);
    }
  }

  async function onRedeemReceived(tokenId: string) {
    if (busyTx || !walletAddress) return;
    if (!confirm("쿠폰을 사용할까요? 토큰이 소각되고 온체인 사용 증빙이 남습니다.")) return;
    setBusyTx(tokenId);
    setError(null);
    try {
      await redeemCoupon(tokenId);
      setReceived(await fetchReceivedCoupons(walletAddress));
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusyTx(null);
    }
  }

  async function onConfirm(tx: string, purchaseId: number) {
    if (busyTx || !walletAddress) return;
    setBusyTx(tx);
    setError(null);
    try {
      await confirmPurchase(purchaseId);
      updateCoupon(walletAddress, tx, { settled: true });
      useStore.getState().bumpCoupons();
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusyTx(null);
    }
  }

  return (
    <div className="gift-overlay" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label="내 쿠폰함" className="gift-modal" onClick={(e) => e.stopPropagation()}>
        <div className="gift-emoji">🎫</div>
        <div className="gift-title">내 쿠폰함</div>
        <div className="gift-sub">
          {walletAddress ? `${coupons.length}장 보유 · ERC-1155 온체인 쿠폰` : "지갑 연결 필요"}
        </div>

        <div className="coupon-list">
          {coupons.length === 0 && (
            <div className="gift-note">노점이나 상점에서 구매하면 여기 담깁니다.</div>
          )}
          {coupons.map((c) => (
            <div key={c.tx}>
            <div className="coupon-row">
              <span className="stall-item-emoji">{c.emoji}</span>
              <span className="coupon-name">
                {c.name}
                <em>
                  {c.from}
                  {c.tokenId ? " · NFT 쿠폰" : ""}
                </em>
              </span>
              {c.purchaseId !== undefined && !c.settled ? (
                <span className="coupon-actions">
                  <button
                    className="gift-btn primary small"
                    disabled={busyTx !== null}
                    onClick={() => onConfirm(c.tx, c.purchaseId!)}
                    title="에스크로 대금을 판매자에게 정산합니다 (확정하지 않으면 24시간 뒤부터 판매자가 장부에서 직접 받아 갈 수 있습니다)"
                  >
                    {busyTx === c.tx ? "처리 중…" : "정산 확정"}
                  </button>
                  {c.disputed ? (
                    <em className="coupon-disputed">분쟁 중</em>
                  ) : (
                    <button
                      className="gift-btn small"
                      disabled={busyTx !== null}
                      onClick={() => onDispute(c.tx, c.purchaseId!)}
                      title="판매자가 대금을 받아 갈 수 있는 때를 7일 뒤로 늦춰 협의할 시간을 둡니다"
                    >
                      신고
                    </button>
                  )}
                </span>
              ) : c.usedTx ? (
                <a
                  className="coupon-price"
                  href={`${explorer}/tx/${c.usedTx}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  사용됨 ↗
                </a>
              ) : c.giftedTx ? (
                <a
                  className="coupon-price"
                  href={`${explorer}/tx/${c.giftedTx}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  선물함 ↗
                </a>
              ) : (
                <span className="coupon-actions">
                  {c.settled && c.tokenId && (
                    <button
                      className="gift-btn primary small"
                      disabled={busyTx !== null}
                      onClick={() => onRedeem(c.tx, c.tokenId!)}
                      title="쿠폰 토큰을 소각하고 온체인 사용 증빙을 남깁니다"
                    >
                      {busyTx === c.tx ? "사용 중…" : "사용"}
                    </button>
                  )}
                  {c.tokenId && (
                    <button
                      className="gift-btn small"
                      disabled={busyTx !== null}
                      onClick={() => {
                        setGiftFor(giftFor === c.tx ? null : c.tx);
                        setGiftAddr("");
                      }}
                      title="쿠폰 토큰(ERC-1155)을 다른 지갑에 보냅니다"
                    >
                      선물
                    </button>
                  )}
                  <a
                    className="coupon-price"
                    href={`${explorer}/tx/${c.tx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {c.settled ? "정산됨 ↗" : `${c.priceEth} ETH ↗`}
                  </a>
                </span>
              )}
            </div>
            {giftFor === c.tx && !c.giftedTx && (
              <div className="coupon-gift-row">
                <input
                  className="gift-input wide"
                  aria-label="쿠폰을 받을 지갑 주소"
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                placeholder="받는 지갑 주소 (0x…)"
                  value={giftAddr}
                  onChange={(e) => setGiftAddr(e.target.value)}
                />
                <button
                  className="gift-btn primary small"
                  disabled={busyTx !== null || recipientError(giftAddr, walletAddress) !== null}
                  onClick={() => onGift(c.tx, c.tokenId!)}
                >
                  {busyTx === c.tx ? "전송 중…" : "보내기"}
                </button>
              </div>
            )}
            {giftFor === c.tx && !c.giftedTx && giftAddr.trim() && recipientError(giftAddr, walletAddress) && (
              <div className="gift-warn coupon-gift-warn">{recipientError(giftAddr, walletAddress)}</div>
            )}
            </div>
          ))}
        </div>

        {received && received.length > 0 && (
          <div className="guild-board">
            <div className="guild-board-title">🎁 받은 쿠폰 (선물)</div>
            {received.map((r) => (
              <div key={r.tokenId} className="guild-row">
                <span className="guild-rank">{r.emoji}</span>
                <span className="guild-name">
                  {r.name}
                  <em className="honor-desc">
                    {" "}
                    {r.fromAddr.slice(0, 6)}…{r.fromAddr.slice(-4)} 님이 보냄
                  </em>
                </span>
                <button
                  className="gift-btn primary small"
                  disabled={busyTx !== null}
                  onClick={() => onRedeemReceived(r.tokenId)}
                >
                  {busyTx === r.tokenId ? "사용 중…" : "사용"}
                </button>
              </div>
            ))}
          </div>
        )}

        {error && <div className="gift-warn">{error}</div>}

        <div className="gift-actions">
          <button className="gift-btn" onClick={close}>
            닫기
          </button>
        </div>
      </div>
    </div>
  );
}
