import type { TechnicianTask } from '@texasrenters/shared';
import { router } from 'expo-router';
import { CheckCircle2Icon, ChevronRightIcon, ListChecksIcon } from 'lucide-react-native';
import { Pressable, Text, View } from 'react-native';

import { registerIcons } from '../lib/icons';
import { taskState, taskWhen } from '../utils/task-clock';
import { PRESS_SURFACE } from './ui';

registerIcons(CheckCircle2Icon, ChevronRightIcon, ListChecksIcon);

/**
 * One task in a list (2026-12-08): what it is, when, where if it is somewhere,
 * and where it stands. Opens the task.
 *
 * A task is not a job: it has no rooms, and often no property. It is drawn as
 * its own kind of row so nobody takes it for a visit with nothing to walk.
 */
export function TaskRow({ task }: { task: TechnicianTask }) {
  const done = Boolean(task.completedAt);
  const state = taskState(task);
  const line = [taskWhen(task), task.address].filter(Boolean).join(' · ');
  return (
    <Pressable
      // Read as one item, as a job's row is.
      accessibilityLabel={['Task', task.title, line, state].filter(Boolean).join(', ')}
      accessibilityRole="button"
      accessibilityHint="Opens this task"
      className={`mx-5 mb-3 flex-row items-center gap-3 rounded-2xl bg-card p-4 ${PRESS_SURFACE}`}
      onPress={() => router.push(`/tasks/${task.id}`)}
    >
      <View importantForAccessibility="no-hide-descendants" className="flex-1 flex-row items-center gap-3">
        <View className={`h-10 w-10 items-center justify-center rounded-full ${done ? 'bg-chart-3/15' : 'bg-primary/10'}`}>
          {done ? (
            <CheckCircle2Icon size={18} className="text-chart-3" />
          ) : (
            <ListChecksIcon size={18} className="text-primary" />
          )}
        </View>
        <View className="min-w-0 flex-1">
          <Text numberOfLines={2} className="text-base font-semibold text-foreground">
            {task.title}
          </Text>
          <Text numberOfLines={1} className="mt-0.5 text-sm text-muted-foreground">
            {line}
          </Text>
          <Text className={`mt-1 text-xs font-semibold ${done ? 'text-chart-3' : 'text-muted-foreground'}`}>{state}</Text>
        </View>
        <ChevronRightIcon size={16} className="text-muted-foreground" />
      </View>
    </Pressable>
  );
}

/**
 * A day's tasks under one small heading, above the day's jobs. Nothing at all
 * on a day with none: most days have none, and an empty "Tasks" would be one
 * more thing to read past.
 */
export function DayTasks({ tasks, title = 'Tasks' }: { tasks: readonly TechnicianTask[]; title?: string }) {
  if (!tasks.length) return null;
  return (
    <View className="mb-1">
      <Text accessibilityRole="header" className="mb-2 mt-1 px-5 text-sm font-semibold text-muted-foreground">
        {title} · {tasks.length}
      </Text>
      {tasks.map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}
    </View>
  );
}
