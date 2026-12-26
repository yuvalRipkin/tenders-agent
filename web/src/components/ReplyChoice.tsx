import type { Reply } from '../data/types.ts';
import { useLanguage } from '../language.ts';

/** Yes, no, or I don't know. */
export function ReplyChoice({ label, chosen, onChoose }: { label: string; chosen: Reply | undefined; onChoose: (reply: Reply) => void }) {
  const { t } = useLanguage();
  const names: [Reply, string][] = [['yes', t('Yes', 'כן')], ['no', t('No', 'לא')], ['unknown', t('I don’t know', 'לא ידוע לי')]];
  return (
    <div className="reply" role="group" aria-label={label}>
      {names.map(([reply, name]) => (
        <button key={reply} type="button" aria-pressed={reply === chosen} onClick={() => onChoose(reply)}>{name}</button>
      ))}
    </div>
  );
}
