import React from 'react';
import { CalendarSettings } from '../../types/widget';
import { WidgetProps, useNow } from '../../widgets/shared';
import { MonthGrid } from './CalendarWidget';

/** One big date with the short weekday and month above it. No tabular digits: they put a foot under the "1". */
const Today: React.FC<{ now: Date }> = ({ now }) => (
  <div className="h-full flex flex-col items-center justify-center whitespace-nowrap">
    <div className="text-[28px] leading-[28px] font-semibold text-ink/50">
      <span className="text-ink/85">{now.toLocaleDateString(undefined, { weekday: 'short' })}</span>{' '}
      {now.toLocaleDateString(undefined, { month: 'short' })}
    </div>
    <div className="text-[112px] leading-[92px] font-semibold tracking-tight text-ink/80">{now.getDate()}</div>
  </div>
);

/** Today's date (small); today's date beside the month (medium). */
export const DateWidget: React.FC<WidgetProps<CalendarSettings>> = ({ size, settings }) => {
  const now = useNow(60000);

  if (size === 'medium') {
    return (
      <div className="w-full h-full flex pl-2 pr-4 gap-3">
        <div className="w-[150px] flex-shrink-0">
          <Today now={now} />
        </div>
        <div className="flex-1 min-w-0 py-3.5">
          <div className="text-[11px] font-bold uppercase text-apple-red mb-0.5">{now.toLocaleDateString(undefined, { month: 'long' })}</div>
          <MonthGrid
            year={now.getFullYear()}
            month={now.getMonth()}
            today={now}
            firstDay={settings.firstDayOfWeek ?? 1}
            cell={16}
            font={9.5}
          />
        </div>
      </div>
    );
  }

  return <Today now={now} />;
};
