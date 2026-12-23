const MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB
const AVATAR_SIZE = 160;

export async function resizeAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Kérlek válassz egy képfájlt (JPEG, PNG vagy WebP).');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('A kiválasztott kép túl nagy (maximum 10 MB).');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Nem sikerült betölteni a képet.'));
      el.src = objectUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('A böngésző nem támogatja a kép átméretezését.');
    }

    const minSide = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = Math.floor((img.naturalWidth - minSide) / 2);
    const sy = Math.floor((img.naturalHeight - minSide) / 2);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, AVATAR_SIZE, AVATAR_SIZE);

    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
