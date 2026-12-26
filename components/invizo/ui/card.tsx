export function Card({
  children,
  className,
  style,
  id,
}: {
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  /** For links that jump to this card. */
  id?: string;
}) {
  return (
    <section id={id} className={className ? `ui-card ${className}` : "ui-card"} style={style}>
      {children}
    </section>
  );
}
