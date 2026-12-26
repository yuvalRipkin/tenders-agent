/** A line of buttons, of which one is chosen. The number comes first everywhere. */
export function Choices<Key extends string>({ choices, chosen, onChoose }: {
  choices: { key: Key; count: number; name: string }[];
  chosen: Key;
  onChoose: (key: Key) => void;
}) {
  return (
    <div className="choices">
      {choices.map(({ key, count, name }) => (
        <button key={key} type="button" aria-pressed={key === chosen} onClick={() => onChoose(key)}>
          {count} {name}
        </button>
      ))}
    </div>
  );
}
