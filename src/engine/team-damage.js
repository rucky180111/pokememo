// ダメージ範囲と「いまの残りHP」から確定数を出すための小さな集計。
// 以前ここにあった「技が受ける側全員にどれだけ入るか」の一覧 (moveDamageVsTeam) は、
// 盤面の予測表示が「対象をタップで切り替える」方式に変わったため撤去した。
// koVsCurrentHp は選出カバー表 (selection-coverage) が使っている。

/**
 * ダメージ範囲と現在の残りHP (%) から、あと何発で倒せるか。
 * 戻り値: {kind: 'sure'|'maybe'|'immune'|'fainted'|'status'|'', label, hits, sureHits} / 計算不能なら null。
 *   sure = この1発で確定で倒せる / maybe = この1発で倒せる可能性がある (既存の予測表示の色分けと同じ意味)。
 *   label は「確N」「乱N」形式 (N発目安)。乱N は最大ダメージで数えた最速の発数。
 */
export function koVsCurrentHp(range, hp) {
  if (!range?.ok) return null;
  if (range.status) return {kind: 'status', label: '変化技', hits: 0, sureHits: 0};
  if (range.immune || !(range.maxPct > 0)) return {kind: 'immune', label: '効果なし', hits: 0, sureHits: 0};
  if (!(hp > 0)) return {kind: 'fainted', label: 'ひんし', hits: 0, sureHits: 0};
  const hits = Math.ceil(hp / range.maxPct);
  const sureHits = range.minPct > 0 ? Math.ceil(hp / range.minPct) : Infinity;
  if (hits === 1) return {kind: sureHits === 1 ? 'sure' : 'maybe', label: sureHits === 1 ? '確1' : '乱1', hits, sureHits};
  return {kind: '', label: sureHits === hits ? `確${hits}` : `乱${hits}`, hits, sureHits};
}
