/**
 * What shows while a screen's data is on its way: soft rows in the shape of
 * the list that will be there, so nothing jumps when it arrives. They fade in
 * only after a moment, so a quick load never flashes them (styles.css).
 */
export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="loading" role="status" aria-label="Завантаження…">
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} />
      ))}
    </div>
  )
}
