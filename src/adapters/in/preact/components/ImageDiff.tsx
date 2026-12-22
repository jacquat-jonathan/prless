import { useEffect, useState } from 'preact/hooks';
import type { FileImage } from '../../../../application/review-model';
import type { FileDiff } from '../../../../domain/types';
import { useReview } from '../review-context';

const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;
export const isImageFile = (file: FileDiff) => file.status === 'binary' && IMAGE.test(file.path);

type Sides = { old: FileImage | null; new: FileImage | null };

/** The images a binary file held before and holds now, side by side. */
export function ImageDiff({ file, load }: { file: FileDiff; load: NonNullable<ReturnType<typeof useReview>['loadImage']> }) {
  const [sides, setSides] = useState<Sides | 'loading' | 'failed'>('loading');
  useEffect(() => {
    let stale = false;
    setSides('loading');
    Promise.all([load(file.oldPath ?? file.path, 'old'), load(file.path, 'new')]).then(
      ([before, after]) => { if (!stale) setSides({ old: before, new: after }); },
      () => { if (!stale) setSides('failed'); },
    );
    return () => { stale = true; };
    // The hash changes with the contents.
  }, [load, file.path, file.oldPath, file.hash]);
  if (sides === 'loading') return <div class="binary-note">Loading image…</div>;
  if (sides === 'failed' || (!sides.old && !sides.new)) return <div class="binary-note">Binary file, not shown.</div>;
  const figure = (label: string, image: FileImage | null) => image && (
    <figure>
      <img src={`data:${image.type};base64,${image.data}`} alt={`${file.path}, ${label.toLowerCase()}`} />
      <figcaption>{label}</figcaption>
    </figure>
  );
  return (
    <div class="image-diff">
      {figure(sides.new ? 'Before' : 'Deleted', sides.old)}
      {figure(sides.old ? 'After' : 'Added', sides.new)}
    </div>
  );
}
