export function goesToAtlasByMatrix(matrix: string | null | undefined): boolean {
  const words = (matrix ?? "").trim().toLowerCase().split(/[\s()-]+/).filter(Boolean).sort();
  return words.length === 2 && words[0] === "live" && /^(neutrophils?|pmns?)$/.test(words[1]);
}
