import { imageUrl, memberImageUrl, type QuestionImage } from '../lib/api';

/**
 * A question's image (#108), under its prompt: sized for phones, with its alt
 * text, loaded lazily unless `eager` (the question being played, which waits
 * for it: `onShown` gets the image's ID once it has loaded or failed to).
 * Players get the public URL; authors and Moderators the member URL
 * (`member`), which also serves images of questions that are not approved
 * yet (SEC-9).
 */
export function QuestionImageView({ image, member = false, small = false, eager = false, onShown }: {
  image: QuestionImage | null;
  member?: boolean;
  small?: boolean;
  eager?: boolean;
  onShown?(imageId: string): void;
}) {
  if (!image) return null;
  const shown = () => onShown?.(image.imageId);
  return (
    <figure className={small ? 'question-image question-image-small' : 'question-image'}>
      {/* Keyed by the image, so the next question never shows the previous picture while its own loads. */}
      <img
        key={image.imageId}
        ref={(element) => { if (element?.complete) shown(); }}
        src={member ? memberImageUrl(image.imageId) : imageUrl(image.imageId)}
        alt={image.alt}
        lang="en"
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        onLoad={shown}
        onError={shown}
      />
    </figure>
  );
}
