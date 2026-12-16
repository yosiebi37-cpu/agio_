'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { getBrowserSupabase } from '@/lib/supabase/client';

interface Props {
  customerId: string;
}

export default function LineQRButton({ customerId }: Props) {
  const [lineUserId, setLineUserId] = useState<string | null | undefined>(undefined);
  const [linkToken, setLinkToken] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    const sb = getBrowserSupabase();
    sb.from('customers')
      .select('line_user_id, line_link_token')
      .eq('id', customerId)
      .maybeSingle()
      .then(({ data }) => {
        setLineUserId(data?.line_user_id ?? null);
        setLinkToken(data?.line_link_token ?? null);
      });
  }, [customerId]);

  const openQR = async () => {
    const oaId = process.env.NEXT_PUBLIC_LINE_OA_ID;
    if (!oaId || !linkToken) return;
    const url = `https://line.me/R/oaMessage/${oaId}/?text=${encodeURIComponent('LINK:' + linkToken)}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 280, margin: 2, color: { dark: '#1A1612', light: '#FAFAF8' } });
    setQrDataUrl(dataUrl);
    setShowModal(true);
  };

  // ロード中
  if (lineUserId === undefined) return null;

  // 連携済み
  if (lineUserId) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#06C755', fontWeight: 500 }}>
        <i className="ti ti-brand-line" style={{ fontSize: 16 }}></i>
        LINE連携済み
      </div>
    );
  }

  // 未連携
  return (
    <>
      <button
        className="btn-line-qr"
        onClick={openQR}
        disabled={!process.env.NEXT_PUBLIC_LINE_OA_ID || !linkToken}
        title={!process.env.NEXT_PUBLIC_LINE_OA_ID ? 'LINE_OA_IDが未設定です' : undefined}
      >
        <i className="ti ti-brand-line"></i>
        LINE連携QRを表示
      </button>

      {showModal && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setShowModal(false)}
        >
          <div
            style={{ background: '#fff', borderRadius: 16, padding: 32, textAlign: 'center', maxWidth: 340, width: '90vw' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4, color: '#1A1612' }}>
              LINE連携
            </div>
            <div style={{ fontSize: 12, color: '#7A7570', marginBottom: 20, lineHeight: 1.6 }}>
              お客様のスマホで下のQRコードを読み取ると<br />
              LINEが開きます。送信ボタンを押すと連携完了です。
            </div>
            {qrDataUrl && (
              <img src={qrDataUrl} alt="LINE連携QR" style={{ width: 240, height: 240, borderRadius: 8, border: '1px solid #E2DBD0' }} />
            )}
            <div style={{ marginTop: 20, fontSize: 11, color: '#8A857F', lineHeight: 1.6 }}>
              連携後は前日にLINEでリマインドが届きます
            </div>
            <button
              onClick={() => setShowModal(false)}
              style={{ marginTop: 16, padding: '8px 24px', borderRadius: 8, border: '1px solid #E2DBD0', background: '#fff', fontSize: 13, cursor: 'pointer', color: '#4A4540' }}
            >
              閉じる
            </button>
          </div>
        </div>
      )}
    </>
  );
}
