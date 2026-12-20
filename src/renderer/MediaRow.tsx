import { memo, useState, useSyncExternalStore } from 'react';
import type { LibraryItem } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Icon } from './Icons.tsx';
import { isMissing, markMissing, onPictureRound, pictureRound } from './pictures.ts';
import { count, formatDuration, formatSize, UNAVAILABLE, type Row } from './view.ts';

export function Picture({ item }: { item: LibraryItem }) {
  const [, refresh] = useState(0);
  const profileId = useApp().state.profile?.id;
  const round = useSyncExternalStore(onPictureRound, pictureRound);
  // An offline file may have a picture again once its drive is back.
  const key = `${profileId}/${item.id}/${item.size}/${item.availability}/${round}`;
  return (
    <span className="picture">
      <Icon name={item.kind} />
      {!isMissing(key) && (
        <img
          key={key}
          src={`thumb/${profileId}/${item.id}?v=${item.size}${round ? `&r=${round}` : ''}`}
          loading="lazy"
          alt=""
          draggable={false}
          onError={() => {
            markMissing(key);
            refresh((times) => times + 1);
          }}
        />
      )}
    </span>
  );
}

export interface MediaRowProps {
  row: Row;
  index: number;
  selected: boolean;
  current: boolean;
  /** When it was opened or added, in views where that matters. */
  when: string;
  tile: boolean;
  /** Its files can be dragged out of the window. */
  draggable: boolean;
}

/** Clicks and keys are handled by MediaList, which finds the row by data-index. */
export const MediaRow = memo(function MediaRow(props: MediaRowProps) {
  return props.row.list ? <ListRow {...props} list={props.row.list} /> : <FileRow {...props} />;
});

/** One line for a whole list that was played. */
function ListRow({ row: { item }, list, index, selected, current, when, tile, draggable }: MediaRowProps & { list: NonNullable<Row['list']> }) {
  const title = `Played ${count(list.rows.length)}`;
  const names = list.rows.slice(0, 5).map((row) => row.item.title).join(', ');
  const className = `${tile ? 'tile' : 'row'}${selected ? ' selected' : ''}${current ? ' current' : ''}`;
  const shared = {
    id: `row-${index}`, className, 'aria-selected': selected, 'aria-expanded': list.open, 'aria-label': `${title}: ${names}`, 'data-index': index,
    draggable: draggable || undefined,
  };
  const button = (action: 'list' | 'more', icon: 'right' | 'open' | 'more', label: string) => (
    <button className={`plain ${action}`} tabIndex={-1} data-action={action} aria-label={label} title={label}>
      <Icon name={icon} />
    </button>
  );
  const toggle = button('list', list.open ? 'open' : 'right', list.open ? 'Hide files' : 'Show files');
  const more = button('more', 'more', 'More');

  if (tile) {
    return (
      <div {...shared} role="gridcell">
        <div className="tile-picture">
          <Picture item={item} />
          <span className="length">{count(list.rows.length)}</span>
          {toggle}
          {more}
        </div>
        <span className="title" title={names}>{title}</span>
        <span className="detail">{when}</span>
      </div>
    );
  }
  return (
    <div {...shared} role="row">
      <div role="gridcell"><span className="picture"><Icon name="playlist" /></span></div>
      <div role="gridcell" className="names">
        <span className="title">{title}</span>
        <span className="detail" title={names}>{names}</span>
      </div>
      {when && <div role="gridcell" className="number when">{when}</div>}
      <div role="gridcell" className="row-actions">{toggle}{more}</div>
    </div>
  );
}

function FileRow({ row: { item, inside }, index, selected, current, when, tile, draggable }: MediaRowProps) {
  const canDrag = (draggable && item.availability === 'available') || undefined;
  const status = item.availability === 'available' ? '' : UNAVAILABLE[item.availability];
  const kind = item.kind === 'music' ? 'Music' : 'Video';
  const duration = formatDuration(item.duration);
  const className = `${tile ? 'tile' : 'row'}${selected ? ' selected' : ''}${current ? ' current' : ''}${status ? ' unavailable' : ''}${inside ? ' inside' : ''}`;
  const name = [item.title, item.artist, status].filter(Boolean).join(', ');
  const star = (
    <button
      className="plain star"
      tabIndex={-1}
      data-action="favorite"
      aria-label={`Favorite ${item.title}`}
      aria-pressed={item.favorite}
      title={item.favorite ? 'Remove from favorites' : 'Add to favorites'}
    >
      <Icon name="star" filled={item.favorite} />
    </button>
  );
  const more = (
    <button
      className="plain more"
      tabIndex={-1}
      data-action="more"
      aria-label={`More for ${item.title}`}
      aria-haspopup="menu"
      title="More"
    >
      <Icon name="more" />
    </button>
  );
  const badge = status && <span className="badge">{status}</span>;

  if (tile) {
    return (
      <div id={`row-${index}`} className={className} role="gridcell" aria-selected={selected} aria-label={name} data-index={index} draggable={canDrag}>
        <div className="tile-picture">
          <Picture item={item} />
          {duration && <span className="length">{duration}</span>}
          {star}
          {more}
        </div>
        <span className="title" title={item.title}>{item.title}</span>
        <span className="detail">{badge || when || item.artist || kind}</span>
      </div>
    );
  }
  return (
    <div id={`row-${index}`} className={className} role="row" aria-selected={selected} aria-label={name} data-index={index} draggable={canDrag}>
      <div role="gridcell"><Picture item={item} /></div>
      <div role="gridcell" className="names">
        <span className="title" title={`${item.title}\n${item.fileName}`}>{item.title}</span>
        <span className="detail">{item.artist || kind}</span>
      </div>
      {badge && <div role="gridcell">{badge}</div>}
      <div role="gridcell" className="album" title={item.album ?? undefined}>{item.album}</div>
      {when && <div role="gridcell" className="number when">{when}</div>}
      <div role="gridcell" className="number length">{duration}</div>
      <div role="gridcell" className="number size">{formatSize(item.size)}</div>
      <div role="gridcell" className="row-actions">{star}{more}</div>
    </div>
  );
}
