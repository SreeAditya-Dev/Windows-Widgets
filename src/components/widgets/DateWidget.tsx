import React from 'react';
import { CalendarSettings } from '../../types/widget';
import { WidgetProps, useNow } from '../../widgets/shared';
import { MonthGrid } from './CalendarWidget';

/** Laid out like the left side of the macOS Calendar widget. No tabular digits: they put a foot under the "1". */
const Today: React.FC<{ now: Date }> = ({ now }) => (
  <>
    <div className="text-[11px] leading-[14px] font-bold uppercase text-apple-red truncate">
      {now.toLocaleDateString(undefined, { weekday: 'long' })}
    </div>
    <div className="text-[37px] leading-[37px] font-normal -mt-px -ml-px">{now.getDate()}</div>
    <div className="mt-[34px] text-[12px] leading-[16px] text-ink/55 truncate">
      {now.toLocaleDateString(undefined, { month: 'long' })} {now.getFullYear()}
    </div>
  </>
);

/** Today's date (small); today's date beside the month (medium). */
export const DateWidget: React.FC<WidgetProps<CalendarSettings>> = ({ size, settings }) => {
  const now = useNow(60000);

  if (size === 'medium') {
    return (
      <div className="w-full h-full flex pl-5 pr-4 gap-4">
        <div className="w-[116px] flex-shrink-0 pt-[18px]">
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

  return (
    <div className="w-full h-full px-5 pt-[18px]">
      <Today now={now} />
    </div>
  );
};
