import { Chessground } from '@lichess-org/chessground';
import { Chess } from 'chess.js';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { FlipButton } from '../ui/flip-button.tsx';

const opening = [
  ['e4', 'White takes the center and opens a diagonal for the bishop on f1.'],
  ['d5', 'Black challenges the pawn on e4.'],
  ['exd5', 'White captures on d5. Black can now recapture with the queen.'],
  ['Qxd5', 'Black wins the pawn back, but the queen is now a target.'],
  ['Nc3', 'White develops a knight and attacks the queen on d5.'],
  ['Qa5', 'The queen escapes the attack and keeps an eye on c3.'],
  ['d4', 'White takes more space and frees the bishop on c1.'],
  ['Nf6', 'Black develops a knight and takes control of e4.'],
] as const;

const initialMove = 4; // 3.Nc3, with the queen under attack.
const game = new Chess();
const positions = opening.map(([san]) => game.move(san));

export function Demo() {
  const [index, select] = useState(initialMove);
  const host = useRef<HTMLElement>(null);
  const ground = useRef<ReturnType<typeof Chessground> | null>(null);
  useEffect(() => {
    const board = Chessground(host.current!, {
      fen: positions[initialMove]!.after,
      viewOnly: true,
      orientation: 'black',
      coordinates: true,
      animation: { enabled: !matchMedia('(prefers-reduced-motion: reduce)').matches, duration: 180 },
      drawable: { enabled: false, visible: false },
    });
    ground.current = board;
    return () => board.destroy();
  }, []);
  useEffect(() => {
    const { after, from, to } = positions[index]!;
    ground.current?.set({ fen: after, lastMove: [from, to] });
  }, [index]);

  return (
    <section
      id="sample"
      aria-label="Example opening"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'ArrowLeft') select(Math.max(0, index - 1));
        else if (event.key === 'ArrowRight') select(Math.min(opening.length - 1, index + 1));
        else return;
        event.preventDefault();
      }}
    >
      <figure className="ib-frame">
        <section
          id="demo-board"
          className="ib-board"
          ref={host}
          role="img"
          aria-label={`Scandinavian Defense after ${opening[index]![0]}`}
        />
      </figure>
      <VStack gap={5}>
        <VStack gap={1}>
          <Heading level={2}>Scandinavian Defense</Heading>
          <Text color="secondary">Select a move to try this example.</Text>
        </VStack>
        <section id="sample-moves" aria-label="Moves">
          <Text className="sample-side" color="secondary" justify="center">White</Text>
          <Text className="sample-side" color="secondary" justify="center">Black</Text>
          {opening.map(([san], i) => (
            <Fragment key={i}>
              {i % 2 === 0 && <Text color="secondary" hasTabularNumbers>{i / 2 + 1}.</Text>}
              <Button
                size="sm"
                label={san}
                aria-label={`${Math.floor(i / 2) + 1}${i % 2 ? '…' : '.'} ${san}`}
                aria-current={i === index ? 'step' : undefined}
                variant="ghost"
                onClick={() => select(i)}
              />
            </Fragment>
          ))}
        </section>
        <Text id="sample-note" aria-live="polite">
          {opening[index]![1]}
        </Text>
        <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
          <HStack gap={1}>
            <IconButton
              label="Previous move"
              icon={<Icon icon={ChevronLeft} />}
              isDisabled={index === 0}
              onClick={() => select(index - 1)}
            />
            <IconButton
              label="Next move"
              icon={<Icon icon={ChevronRight} />}
              isDisabled={index === opening.length - 1}
              onClick={() => select(index + 1)}
            />
          </HStack>
          <FlipButton onFlip={() => ground.current?.toggleOrientation()} />
        </HStack>
      </VStack>
    </section>
  );
}
