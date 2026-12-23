export default function Field({ label, name, error, hint, children, ...input }) {
  const note = error || hint;
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <div className="control">
        <input
          id={name}
          name={name}
          required
          aria-invalid={Boolean(error)}
          aria-describedby={note ? `${name}-note` : undefined}
          {...input}
        />
        {children}
      </div>
      {note && (
        <p id={`${name}-note`} className={error ? 'note note-error' : 'note'}>
          {note}
        </p>
      )}
    </div>
  );
}
