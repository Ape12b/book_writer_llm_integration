import { useState } from 'react';
import { HubDialog } from '../hub/HubDialog';
import { NavigationButton } from '../components/Navigation';

/** Two quiet breaks; the host preserves the workspace and restores it when the break closes. */
export function TakeABreath({ onMeditate, onReflect, onOpen, onClose }: {
  onMeditate(): void; onReflect(): void; onOpen?(): void; onClose?(): void;
}) {
  const [open, setOpen] = useState(false);
  const show = () => { setOpen(true); onOpen?.(); };
  const hide = () => { setOpen(false); onClose?.(); };
  const choose = (go: () => void) => () => { setOpen(false); go(); };
  return (
    <>
      <NavigationButton icon="breath" className="pp-breath" onClick={show} aria-haspopup="dialog" aria-expanded={open} title="Take a breath">
        <span className="pp-breath-label">Take a breath</span>
      </NavigationButton>
      {open && (
        <HubDialog title="Take a breath" onClose={hide}>
          <p>Step away from the page. Whatever you were doing waits for you.</p>
          <div className="pp-breath-choices">
            <button className="hub-gold" onClick={choose(onMeditate)}>Meditate</button>
            <button className="hub-gold" onClick={choose(onReflect)}>Reflect</button>
          </div>
        </HubDialog>
      )}
    </>
  );
}
