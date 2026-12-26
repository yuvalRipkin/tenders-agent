/** The same question, whatever its spaces, capitals and punctuation. */
export const plain = (question: string) => question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
