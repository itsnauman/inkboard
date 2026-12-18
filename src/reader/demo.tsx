import { Chessground } from '@lichess-org/chessground';
import { Chess } from 'chess.js';

import { useEffect, useRef, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { HStack } from '@astryxdesign/core/HStack';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { FlipButton } from '../ui/flip-button.tsx';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { VStack } from '@astryxdesign/core/VStack';

const opening = [
  ['e4', 'White takes space in the center and opens a diagonal for the bishop.'],
  ['d5', 'Black immediately challenges the pawn on e4.'],
  ['exd5', 'White captures the pawn on d5.'],
  ['Qxd5', 'Black recaptures with the queen.'],
  ['Nc3', 'White develops a knight with an attack on the queen.'],
  ['Qa5', 'The queen retreats along the fifth rank.'],
  ['d4', 'White takes space and opens the diagonal for the bishop on c1.'],
  ['Nf6', 'The knight on f6 controls e4.'],
] as const;

const game = new Chess();
const positions = opening.map(([san]) => game.move(san));

export function Demo() {
  const [index, select] = useState(opening.length - 1);
  const host = useRef<HTMLDivElement>(null);
  const ground = useRef<ReturnType<typeof Chessground> | null>(null);
  useEffect(() => {
    const board = Chessground(host.current!, {
      viewOnly: true,
      orientation: 'black',
      coordinates: true,
      animation: { enabled: !matchMedia('(prefers-reduced-motion: reduce)').matches, duration: 180 },
      drawable: { enabled: false },
    });
    ground.current = board;
    return () => board.destroy();
  }, []);
  useEffect(() => {
    const { after, from, to } = positions[index]!;
    ground.current?.set({ fen: after, lastMove: index === opening.length - 1 ? undefined : [from, to] });
  }, [index]);
  return (
    <Card padding={5}>
      <section id="sample" aria-label="Example opening">
        <figure className="ib-frame">
          <div
            id="demo-board"
            className="ib-board"
            ref={host}
            role="img"
            aria-label={`Scandinavian Defense after ${opening[index]![0]}`}
          />
        </figure>
        <VStack gap={4}>
          <Heading level={2}>Scandinavian Defense</Heading>
          <Text color="secondary">Try a move to see the position on the board.</Text>
          <section id="sample-moves" aria-label="Moves">
            {opening.map(([san], i) => (
              <ToggleButton
                key={i}
                size="sm"
                label={i % 2 ? san : `${i / 2 + 1}.${san}`}
                isPressed={i === index}
                onPressedChange={() => select(i)}
              />
            ))}
          </section>
          <Text id="sample-note" aria-live="polite">
            {opening[index]![1]}
          </Text>
          <HStack gap={2} vAlign="center">
            <IconButton
              size="sm"
              variant="secondary"
              label="Previous move"
              icon={<Icon icon={ChevronLeft} />}
              isDisabled={index === 0}
              onClick={() => select(index - 1)}
            />
            <IconButton
              size="sm"
              variant="secondary"
              label="Next move"
              icon={<Icon icon={ChevronRight} />}
              isDisabled={index === opening.length - 1}
              onClick={() => select(index + 1)}
            />
            <FlipButton onFlip={() => ground.current?.toggleOrientation()} />
          </HStack>
        </VStack>
      </section>
    </Card>
  );
}
