// A QR code drawn from the server's rows ("1" dark), always dark on white with a quiet zone, whatever the
// theme: phone cameras read that best.
import { useMemo } from 'react';

export function QrCode({ rows, label, size = 232 }: { rows: string[]; label: string; size?: number }) {
  const n = rows.length;
  const quiet = 4;
  const path = useMemo(() => {
    let d = '';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) if (row[x] === '1') d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    });
    return d;
  }, [rows]);
  const box = n + quiet * 2;
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${box} ${box}`} width={size} height={size} shapeRendering="crispEdges" className="block rounded-md">
      <rect width={box} height={box} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
