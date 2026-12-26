export function CardHeader({ children, actions }: { children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="ui-card-head">
      <h2>{children}</h2>
      {actions ? <div className="ui-actions">{actions}</div> : null}
    </div>
  );
}
