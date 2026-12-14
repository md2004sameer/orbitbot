// Bound the longest common subsequence table for large pasted passages.
function tokens(text) {
  return text.match(/[\p{L}\p{M}\p{N}]+|\s+|[^\s\p{L}\p{M}\p{N}]/gu) || [];
}

export function wordDiff(before, after) {
  const a = tokens(before);
  const b = tokens(after);
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  if ((endA - start + 1) * (endB - start + 1) > 300000) {
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }
  }
  const parts = [];
  function add(type, value) {
    if (!value) return;
    if (parts.at(-1)?.type === type) parts.at(-1).value += value;
    else parts.push({ type, value });
  }
  add("same", a.slice(0, start).join(""));
  const width = endB - start + 1;
  if ((endA - start + 1) * width > 300000) {
    add("del", a.slice(start, endA).join(""));
    add("ins", b.slice(start, endB).join(""));
  } else {
    const lengths = new Uint16Array((endA - start + 1) * width);
    const index = (i, j) => (i - start) * width + j - start;
    for (let i = endA - 1; i >= start; i--) {
      for (let j = endB - 1; j >= start; j--) {
        const k = index(i, j);
        lengths[k] = a[i] === b[j] ? lengths[k + width + 1] + 1 : Math.max(lengths[k + width], lengths[k + 1]);
      }
    }
    let i = start, j = start;
    while (i < endA || j < endB) {
      const k = index(i, j);
      if (i < endA && j < endB && a[i] === b[j]) {
        add("same", a[i++]);
        j++;
      } else if (j === endB || (i < endA && lengths[k + width] >= lengths[k + 1])) add("del", a[i++]);
      else add("ins", b[j++]);
    }
  }
  add("same", a.slice(endA).join(""));
  return parts;
}

export function showDifference(element, before, after, parts) {
  element.classList.add("ai-difference");
  element.replaceChildren();
  for (const { type, value } of parts || wordDiff(before, after)) {
    if (type === "same") element.append(value);
    else {
      const mark = document.createElement(type);
      mark.textContent = value;
      element.append(mark);
    }
  }
}
