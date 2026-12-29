import type { PathContent, VariedPathContent } from './ValidationTypes';

export const CONTENT_VARIATORS = [
  (content: string) => content.replace(/\r?\n/g, '\r\n'),
  (content: string) => content.replace(/\r\n/g, '\n'),
];

export const ENDING_VARIATORS = [
  (content: string) => content.trimEnd(),
  (content: string) => content.trimEnd() + '\n',
  (content: string) => content.trimEnd() + '\r\n',
  (content: string) => content + '\n',
  (content: string) => content + '\r\n',
];

/**
 * The groupBy function is a function that takes an
 * array and a key as input,and returns an object containing
 * an index of the array elements grouped by the value of
 * the specified key.
 */
export function groupBy<T extends { [index: string]: any }>(
  xs: T[],
  key: string,
): { index?: T[] } {
  return xs.reduce(function (rv: { [index: string]: T[] }, x: T) {
    (rv[x[key]] = rv[x[key]] || []).push(x);
    return rv;
  }, {});
}

export function reorderAlphabetically(obj: any): any {
  // Do not reorder arrays or other types
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return obj;
  }

  const ordered: any = {};

  Object.keys(obj)
    // Byte order of the UTF-8 keys, as solc sorts them (std::map). UTF-16 code
    // unit order gives the same result, except for keys that differ at a
    // character above U+FFFF (emoji), which we ignore.
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .forEach((key: string) => {
      ordered[key] = reorderAlphabetically(obj[key]);
    });

  return ordered;
}

export function generateVariations(
  pathContent: PathContent,
): VariedPathContent[] {
  const variations: {
    content: string;
    contentVariator: number;
    endingVariator: number;
  }[] = [];
  const original = pathContent.content;
  for (const [
    CONTENT_VARIATORS_INDEX,
    contentVariator,
  ] of CONTENT_VARIATORS.entries()) {
    const variatedContent = contentVariator(original);
    for (const [
      ENDING_VARIATORS_INDEX,
      endingVariator,
    ] of ENDING_VARIATORS.entries()) {
      const variation = endingVariator(variatedContent);
      variations.push({
        content: variation,
        contentVariator: CONTENT_VARIATORS_INDEX,
        endingVariator: ENDING_VARIATORS_INDEX,
      });
    }
  }

  return variations.map(({ content, contentVariator, endingVariator }) => {
    return {
      content,
      path: pathContent.path,
      variation: contentVariator + '.' + endingVariator,
    };
  });
}
