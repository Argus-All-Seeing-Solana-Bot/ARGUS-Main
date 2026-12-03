export type ReceiptTheme = 'signal' | 'sticker';

const palettes = {
  signal: {
    background: '#090612',
    glow: '#281458',
    edge: '#6547a1',
    accent: '#c4a4ff',
    panel: '#110a21',
    chart: '#0c0817',
    ink: '#f9f0ff',
    muted: '#c5b8d7',
    marker: '#c9aeff',
  },
  sticker: {
    background: '#201020',
    glow: '#6e2b47',
    edge: '#bb695e',
    accent: '#ffac92',
    panel: '#26132e',
    chart: '#160c22',
    ink: '#fff2df',
    muted: '#e5c4db',
    marker: '#ffc1a8',
  },
};

function dot(context: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string) {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fillStyle = color;
  context.fill();
}

function signalArt(context: CanvasRenderingContext2D) {
  context.strokeStyle = '#b590ff30';
  context.lineWidth = 1;
  for (let radius = 30; radius <= 190; radius += 20) {
    context.beginPath();
    context.arc(806, 102, radius, 0, Math.PI * 2);
    context.stroke();
  }
  for (let y = 31; y <= 154; y += 14) {
    for (let x = 605; x <= 962; x += 14) dot(context, x, y, 0.9, '#c2a8ff35');
  }
  dot(context, 858, 132, 4, '#a66aff');
  dot(context, 764, 56, 3, '#d6c6ff');
  dot(context, 938, 58, 2, '#c2a8ff');
}

function stickerArt(context: CanvasRenderingContext2D) {
  context.save();
  context.translate(750, 100);
  context.rotate(-0.15);
  context.scale(0.9, 0.9);
  context.strokeStyle = '#ffbb9b38';
  context.lineWidth = 12;
  for (let y = -42; y <= 42; y += 21) {
    context.beginPath();
    context.ellipse(0, y, 100, 19, -0.02, 0, Math.PI * 2);
    context.stroke();
  }
  context.lineWidth = 5;
  context.lineJoin = 'round';
  context.strokeStyle = '#231335';
  context.fillStyle = '#ffcaad';
  context.beginPath();
  context.moveTo(-1, -28);
  context.lineTo(32, -40);
  context.lineTo(27, -16);
  context.lineTo(56, -9);
  context.lineTo(32, 11);
  context.lineTo(39, 36);
  context.lineTo(5, 28);
  context.lineTo(-18, 45);
  context.lineTo(-22, 23);
  context.lineTo(-49, 17);
  context.lineTo(-33, -1);
  context.lineTo(-47, -25);
  context.closePath();
  context.fill();
  context.stroke();
  context.fillStyle = '#fff4df';
  context.beginPath();
  context.ellipse(4, 3, 26, 17, -0.08, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  dot(context, 12, 4, 11, '#8e56df');
  dot(context, 14, 4, 5.5, '#25163b');
  dot(context, 16, 1, 2, '#fff4df');
  context.restore();
}

export function paintReceiptFrame(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  theme: ReceiptTheme,
) {
  const palette = palettes[theme];
  context.fillStyle = palette.background;
  context.fillRect(0, 0, width, height);

  context.save();
  context.beginPath();
  context.roundRect(16, 16, width - 32, height - 32, 20);
  context.clip();
  const background = context.createRadialGradient(785, 56, 32, 785, 56, 860);
  background.addColorStop(0, palette.glow);
  background.addColorStop(1, palette.background);
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  if (theme === 'sticker') stickerArt(context);
  else signalArt(context);
  context.restore();

  context.beginPath();
  context.roundRect(16, 16, width - 32, height - 32, 20);
  context.strokeStyle = palette.edge;
  context.lineWidth = 2;
  context.stroke();
  return palette;
}

export function paintReceiptMark(context: CanvasRenderingContext2D, x: number, y: number, color: string) {
  context.save();
  context.translate(x, y);
  context.lineJoin = 'round';
  context.lineWidth = 2.3;
  context.strokeStyle = color;
  context.beginPath();
  context.moveTo(18, 1);
  context.lineTo(35, 30);
  context.lineTo(1, 30);
  context.closePath();
  context.stroke();
  context.fillStyle = color;
  context.beginPath();
  context.moveTo(8, 21);
  context.quadraticCurveTo(18, 11, 28, 21);
  context.quadraticCurveTo(18, 30, 8, 21);
  context.fill();
  dot(context, 18, 21, 4.2, '#761cf4');
  dot(context, 18, 21, 1.65, '#100d18');
  context.restore();
}
