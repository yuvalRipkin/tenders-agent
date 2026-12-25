/** Characters that a person does not see: control, zero width, text direction, tags, variation selectors and blank letters. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;
const ADDRESS = /[a-z][a-z\d+.-]*:\/\/\S*|www\.\S+|\S+@\S+/gi;

/**
 * One line of text that others wrote, without web and mail addresses. An address needs `://`, `www.`
 * or `@` to be recognised: `example.com/a` stays, because it looks like `ASP.NET/C#`.
 */
export function withoutAddresses(text: string): string {
  return text.replace(ADDRESS, '').replace(/\s+/g, ' ').trim();
}

/**
 * Text that others wrote, made ready for another agent to read. Text that a person cannot see is
 * dropped, because it can carry instructions that nobody would notice. The words themselves stay,
 * and can still try to instruct the reader.
 */
export function outsideText(text: string, maxLength: number): string {
  // Spaces first, so that a line break separates words instead of joining them.
  return shorten(withoutAddresses(text.replace(/\s+/g, ' ').replace(INVISIBLE, '')), maxLength);
}

/** Counts code points, so that no character is cut in half. */
export function shorten(text: string, maxLength: number): string {
  const characters = [...text];
  return characters.length <= maxLength ? text : `${characters.slice(0, maxLength - 1).join('')}…`;
}

/**
 * One line of Markdown that shows as plain text. The only link in an entry is the official page, so an address that reached
 * a title or a reason is dropped, and Markdown cannot turn text into a link.
 */
export function plain(text: string): string {
  return withoutAddresses(text).replace(/[\\`*_[\]<>]/g, '\\$&');
}

/** Undoes the escapes of `plain`. */
export const unescapeMarkdown = (text: string) => text.replace(/\\([\\`*_[\]<>])/g, '$1');
