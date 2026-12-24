import { imageUrl, memberImageUrl, type QuestionImage } from '../lib/api';

/**
 * A question's image (#108), under its prompt: sized for phones, loaded
 * lazily, with its alt text. Players get the public URL; authors and
 * Moderators the member URL (`member`), which also serves images of
 * questions that are not approved yet (SEC-9).
 */
export function QuestionImageView({ image, member = false, small = false }: { image: QuestionImage | null; member?: boolean; small?: boolean }) {
  if (!image) return null;
  return (
    <figure className={small ? 'question-image question-image-small' : 'question-image'}>
      {/* Keyed by the image, so the next question never shows the previous picture while its own loads. */}
      <img key={image.imageId} src={member ? memberImageUrl(image.imageId) : imageUrl(image.imageId)} alt={image.alt} lang="en" loading="lazy" decoding="async" />
    </figure>
  );
}
