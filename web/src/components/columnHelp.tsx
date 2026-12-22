/**
 * What each column means, open on a tap. Header tooltips don't show on touch
 * screens, and the pick list is mostly used on phones and tablets.
 */
export function ColumnHelp({ items }: { items: [label: string, meaning: string][] }) {
  if (!items.length) return null;
  return (
    <details className="column-help">
      <summary>What the columns mean</summary>
      <dl>
        {items.map(([label, meaning]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
