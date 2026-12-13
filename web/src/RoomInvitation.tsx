import { useEffect, useRef } from 'react';
import qrCode from 'qrcode-generator';
import jsQR from 'jsqr';
import './local-room-probe.css';

export function InviteScanner({ onScan, onError }: { onScan: (value: string) => void; onError: (message: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const preview = video.current!;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    async function scan() {
      try {
        if (!context) throw new Error('Canvas unavailable');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (cancelled) { stream.getTracks().forEach(track => track.stop()); return; }
        preview.srcObject = stream;
        await preview.play();
        if (cancelled) return;
        timer = window.setInterval(() => {
          if (preview.readyState < 2 || !preview.videoWidth || !preview.videoHeight) return;
          canvas.width = 480;
          canvas.height = Math.round(canvas.width * preview.videoHeight / preview.videoWidth);
          context.drawImage(preview, 0, 0, canvas.width, canvas.height);
          const frame = context.getImageData(0, 0, canvas.width, canvas.height);
          const value = jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' })?.data;
          if (value?.startsWith('FS1:')) {
            window.clearInterval(timer);
            onScan(value);
          }
        }, 200);
      } catch {
        if (!cancelled) onError('Камера недоступна. Можно вставить приглашение вручную.');
      }
    }
    void scan();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach(track => track.stop());
    };
  }, [onError, onScan]);
  return <video ref={video} muted playsInline className="room-probe-camera" aria-label="Сканирование QR" />;
}

export function InvitationQr({ invitation }: { invitation: string }) {
  const qr = qrCode(0, 'M');
  qr.addData(invitation);
  qr.make();
  return <img className="room-probe-qr" src={qr.createDataURL(5, 20)} alt="QR приглашения в комнату" />;
}
