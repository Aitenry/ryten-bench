import React from 'react'
import type { GitGraphRow } from '@shared/harness/git'

/**
 * One row of the multi-lane history graph.
 *
 * The pure `layoutCommitGraph` model provides the commit lane, pass-through lanes and parent
 * edges; this component only turns them into SVG paths. Colors are set by the parent class so the
 * unpushed segment is blue and pushed history is amber.
 */

const GRAPH_WIDTH = 40
const GRAPH_ROW_HEIGHT = 23
const LANE_LEFT = 9
const LANE_GAP = 11
const CENTER_Y = GRAPH_ROW_HEIGHT / 2

const laneX = (lane: number): number => LANE_LEFT + Math.max(0, lane) * LANE_GAP

interface CommitGraphProps {
  row: GitGraphRow
  unpushed: boolean
  first?: boolean
}

const CommitGraph: React.FC<CommitGraphProps> = ({ row, unpushed, first = false }) => {
  const color = 'currentColor'
  const lanes = Math.max(1, row.laneCount)
  const x = laneX(row.lane)

  return (
    <svg
      className={`gd-graph-svg ${unpushed ? 'is-unpushed' : 'is-pushed'}`}
      width={GRAPH_WIDTH}
      height={GRAPH_ROW_HEIGHT}
      viewBox={`0 0 ${GRAPH_WIDTH} ${GRAPH_ROW_HEIGHT}`}
      aria-hidden="true"
    >
      {row.throughLanes
        .filter((lane) => lane >= 0 && lane < lanes)
        .map((lane) => (
          <path
            key={`through-${lane}`}
            d={`M${laneX(lane)} 0V${GRAPH_ROW_HEIGHT}`}
            fill="none"
            stroke={color}
            strokeWidth="1.1"
            strokeLinecap="round"
          />
        ))}
      {!first ? (
        <path
          d={`M${x} 0V${CENTER_Y}`}
          fill="none"
          stroke={color}
          strokeWidth="1.1"
          strokeLinecap="round"
        />
      ) : null}
      {row.incomingLanes
        .filter((lane) => lane >= 0 && lane < lanes)
        .map((lane) => {
          const source = laneX(lane)
          return (
            <path
              key={`incoming-${lane}`}
              d={`M${source} 0C${source} ${CENTER_Y - 5.5},${x} ${CENTER_Y - 6},${x} ${CENTER_Y}`}
              fill="none"
              stroke={color}
              strokeWidth="1.1"
              strokeLinecap="round"
            />
          )
        })}
      {row.edges.map((edge, index) => {
        const target = laneX(edge.toLane)
        const path =
          edge.toLane === row.lane
            ? `M${x} ${CENTER_Y}V${GRAPH_ROW_HEIGHT}`
            : `M${x} ${CENTER_Y}C${x} ${CENTER_Y + 6.5},${target} ${CENTER_Y + 5.5},${target} ${GRAPH_ROW_HEIGHT}`
        return (
          <path
            key={`edge-${edge.parentHash}-${index}`}
            d={path}
            fill="none"
            stroke={color}
            strokeWidth="1.1"
            strokeLinecap="round"
          />
        )
      })}
      {row.merge ? (
        <>
          <circle
            cx={x}
            cy={CENTER_Y}
            r="5.1"
            fill="var(--gd-bg)"
            stroke={color}
            strokeWidth="1.5"
          />
          <circle cx={x} cy={CENTER_Y} r="2" fill={color} />
        </>
      ) : (
        <circle cx={x} cy={CENTER_Y} r="2.8" fill={color} />
      )}
    </svg>
  )
}

export default CommitGraph
