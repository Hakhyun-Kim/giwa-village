import { useEffect, useState } from "react";
import { useStore } from "../state/store";
import {
  fetchMySales,
  refundSale,
  releaseSale,
  fetchOffersFor,
  acceptOfferOnChain,
  closeStallOnChain,
  type SellerSale,
  type StallOffer,
} from "../chain/village";
import { shortAddress } from "../wallet/wallet";
import { giwaSepolia } from "../config/giwa";
import { txErrorText } from "../net/txError";
import { releaseHint } from "../ledger/escrowBook";

/** 판매자 장부 — 내 노점의 온체인 판매·분쟁 목록 + 환불 */
export default function SellerLedgerDialog() {
  const open = useStore((s) => s.ledgerOpen);
  const walletAddress = useStore((s) => s.walletAddress);
  const [sales, setSales] = useState<SellerSale[] | null>(null);
  const [offers, setOffers] = useState<StallOffer[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !walletAddress) return;
    setSales(null);
    setOffers([]);
    void fetchMySales(walletAddress)
      .then(setSales)
      .catch(() => setError("체인 조회 실패 — 잠시 후 다시 열어주세요."));
    void fetchOffersFor(walletAddress).then(setOffers).catch(() => {});
  }, [open, walletAddress]);

  if (!open) return null;
  const explorer = giwaSepolia.blockExplorers.default.url;

  function close() {
    useStore.getState().setLedgerOpen(false);
    setError(null);
  }

  async function onRefund(purchaseId: number) {
    if (busy !== null || !walletAddress) return;
    if (!confirm("이 판매 대금을 구매자에게 환불할까요?")) return;
    setBusy(purchaseId);
    setError(null);
    try {
      await refundSale(purchaseId);
      setSales(await fetchMySales(walletAddress));
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function onRelease(purchaseId: number) {
    if (busy !== null || !walletAddress) return;
    setBusy(purchaseId);
    setError(null);
    try {
      await releaseSale(purchaseId);
      setSales(await fetchMySales(walletAddress));
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function onAccept(id: number) {
    if (busy !== null || !walletAddress) return;
    setBusy(id);
    setError(null);
    try {
      await acceptOfferOnChain(id);
      setOffers(await fetchOffersFor(walletAddress));
      setSales(await fetchMySales(walletAddress));
    } catch (err) {
      setError(txErrorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="gift-overlay" onClick={close}>
      <div role="dialog" aria-modal="true" aria-label="판매 장부" className="gift-modal guild-modal" onClick={(e) => e.stopPropagation()}>
        <div className="gift-emoji">📒</div>
        <div className="gift-title">판매 장부</div>
        <div className="gift-sub">내 노점의 온체인 판매·흥정 · 분쟁은 환불로 해결</div>

        {offers.length > 0 && (
          <div className="guild-board" style={{ borderTop: "none", paddingTop: 4 }}>
            <div className="guild-board-title">💬 받은 흥정</div>
            {offers.map((o) => (
              <div key={o.id} className="guild-row">
                <span className="guild-name">
                  {o.itemName}
                  <em className="honor-desc">
                    {" "}
                    {shortAddress(o.buyer)} 제안 · {o.amountEth} ETH
                  </em>
                </span>
                <button
                  className="gift-btn primary small"
                  disabled={busy !== null}
                  onClick={() => onAccept(o.id)}
                  title="제안가로 즉시 체결 — 대금 정산 + 쿠폰 전달이 한 번에"
                >
                  {busy === o.id ? "체결 중…" : "수락"}
                </button>
              </div>
            ))}
          </div>
        )}

        {!sales && !error && <div className="gift-note">체인에서 불러오는 중…</div>}
        {sales && sales.length === 0 && (
          <div className="gift-note">아직 판매가 없습니다.</div>
        )}

        {sales && sales.length > 0 && (
          <div className="guild-board" style={{ borderTop: "none", paddingTop: 4 }}>
            {sales.map((s) => (
              <div key={s.purchaseId} className="guild-row">
                <span className="guild-name">
                  {s.itemName}
                  <em className="honor-desc">
                    {" "}
                    {shortAddress(s.buyer)} · {s.amountEth} ETH
                  </em>
                </span>
                {s.settled ? (
                  <a
                    className="coupon-price"
                    href={`${explorer}/tx/${s.tx}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    정산됨 ↗
                  </a>
                ) : (
                  <span className="coupon-actions">
                    {s.disputed && <em className="coupon-disputed">분쟁 중</em>}
                    {releaseHint(s.releaseAt, Date.now() / 1000) && (
                      <em className="honor-desc" title="이 시각이 지나면 에스크로 대금을 받을 수 있습니다 (구매자가 먼저 확정하면 그때 바로 정산)">
                        {releaseHint(s.releaseAt, Date.now() / 1000)}
                      </em>
                    )}
                    {s.releaseAt * 1000 <= Date.now() && (
                      <button
                        className="gift-btn primary small"
                        disabled={busy !== null}
                        onClick={() => onRelease(s.purchaseId)}
                        title="정산 가능 시각이 지났습니다 — 에스크로 대금을 내 지갑으로 받습니다"
                      >
                        {busy === s.purchaseId ? "처리 중…" : "정산 받기"}
                      </button>
                    )}
                    <button
                      className="gift-btn small"
                      disabled={busy !== null}
                      onClick={() => onRefund(s.purchaseId)}
                    >
                      {busy === s.purchaseId ? "환불 중…" : "환불"}
                    </button>
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {error && <div className="gift-warn">{error}</div>}

        <div className="gift-actions">
          <button
            className="gift-btn"
            onClick={() => {
              // 노점 상품은 openStall 이 체인에 값을 박는다(buyStall) — 따로 list/unlist 할 것이 없다
              void closeStallOnChain().catch((e) => useStore.getState().setWalletError(txErrorText(e, 120)));
              close();
            }}
          >
            🧺 노점 닫기
          </button>
          <button className="gift-btn" onClick={close}>
            닫기
          </button>
        </div>
        <div className="gift-note">
          미정산 대금은 구매자가 확정하거나, 24시간 뒤(분쟁 시 7일 뒤) 여기서 ‘정산 받기’로 받습니다 — 저절로 넘어오지 않습니다
        </div>
      </div>
    </div>
  );
}
