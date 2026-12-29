export type Attachment = { dataUrl: string; mediaType: string };

export async function readImage(file: File): Promise<Attachment> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG or WebP image.');
  }
  if (file.size > 7_000_000) throw new Error('Choose an image up to 7 MB.');

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = dataUrl;
  try {
    await image.decode();
  } catch {
    throw new Error('Could not open that image. Try another file.');
  }
  if (Math.max(image.naturalWidth, image.naturalHeight) > 8000) {
    throw new Error('Choose an image no wider or taller than 8,000 pixels.');
  }
  return { dataUrl, mediaType: file.type };
}

export async function readImages(files: FileList, count: number) {
  if (count + files.length > 4) throw new Error('Attach up to four images per message.');
  // Clipboard and drag data are only available during the event.
  const images: Attachment[] = [];
  for (const file of Array.from(files)) images.push(await readImage(file));
  return images;
}

export function thumbnails(images: Attachment[], remove?: (index: number) => void) {
  const fragment = document.createDocumentFragment();
  images.forEach(({ dataUrl }, index) => {
    const image = new Image();
    image.src = dataUrl;
    image.alt = 'Image ' + (index + 1);
    if (!remove) {
      fragment.append(image);
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.title = 'Remove image ' + (index + 1);
    button.setAttribute('aria-label', button.title);
    button.append(image);
    button.addEventListener('click', () => remove(index));
    fragment.append(button);
  });
  return fragment;
}
