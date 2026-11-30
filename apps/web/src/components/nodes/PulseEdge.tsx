import { BaseEdge, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react';
import { memo, useEffect, useRef } from 'react';

export type PulseEdgeData = { pulse?: number; taken?: boolean; ai?: boolean };
export type PulseEdgeType = Edge<PulseEdgeData, 'pulse'>;

const reduceMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Conexión que, cada vez que pasan datos por ella, lanza un pulso de origen a destino. */
function PulseEdgeImpl(props: EdgeProps<PulseEdgeType>) {
  const [path] = getBezierPath(props);
  const taken = props.data?.taken;
  const pulse = props.data?.pulse ?? 0;

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        style={{
          stroke: props.selected || taken ? 'var(--c-cobalt)' : 'var(--c-ink-3)',
          strokeWidth: taken ? 2.25 : 1.5,
          strokeDasharray: props.data?.ai ? '5 4' : undefined,
          transition: 'stroke 300ms',
        }}
      />
      {pulse > 0 && !reduceMotion && <Pulse key={pulse} path={path} />}
    </>
  );
}

function Pulse({ path }: { path: string }) {
  const motion = useRef<SVGAnimateMotionElement>(null);
  const fade = useRef<SVGAnimateElement>(null);
  useEffect(() => {
    motion.current?.beginElement();
    fade.current?.beginElement();
  }, []);
  return (
    <circle r="5.5" fill="var(--c-cobalt)" stroke="var(--c-surface)" strokeWidth="2" opacity="0">
      <animateMotion ref={motion} dur="0.9s" begin="indefinite" fill="freeze" path={path} calcMode="spline" keyTimes="0;1" keySplines="0.4 0 0.2 1" />
      <animate ref={fade} attributeName="opacity" values="1;1;0" keyTimes="0;0.85;1" dur="0.9s" begin="indefinite" fill="freeze" />
    </circle>
  );
}

export const PulseEdge = memo(PulseEdgeImpl);
export const edgeTypes = { pulse: PulseEdge };
