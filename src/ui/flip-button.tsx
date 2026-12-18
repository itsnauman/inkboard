import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { ArrowDownUp } from 'lucide-react';

export function FlipButton({ onFlip, shortcut }: { onFlip(): void; shortcut?: string }) {
  return (
    <Button
      size="sm"
      variant="secondary"
      label="Flip"
      tooltip={shortcut ? `Flip the board (${shortcut})` : 'Flip the board'}
      aria-keyshortcuts={shortcut}
      icon={<Icon icon={ArrowDownUp} />}
      onClick={onFlip}
    />
  );
}
