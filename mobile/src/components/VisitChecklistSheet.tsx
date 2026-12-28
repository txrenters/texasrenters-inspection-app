import { ANSWERABLE_KINDS, MAX_ANSWER_TEXT, type ChecklistItem, type ChecklistAnswer, type VisitChecklistFill } from '@texasrenters/shared';
import { CheckIcon } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { Button } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { texasToday } from '@/src/utils/job-day';
import { answersOfDraft, draftOfAnswers, type ChecklistDraft } from '@/src/utils/visit-work';

registerIcons(CheckIcon);

/** One line of a checklist: a section's heading, or a question with the box its kind takes. */
function Line({
  item,
  value,
  editable,
  onChange,
}: {
  item: ChecklistItem;
  value: string | boolean | undefined;
  editable: boolean;
  onChange: (next: string | boolean) => void;
}) {
  const theme = useThemeColors();
  if (item.kind === 'SECTION') return <Text className="pt-2 text-base font-bold text-foreground">{item.label}</Text>;

  const label = (
    <Text className="text-sm font-semibold text-foreground">
      {item.label}
      {item.required ? <Text className="text-destructive"> *</Text> : null}
    </Text>
  );

  if (!ANSWERABLE_KINDS.includes(item.kind))
    return (
      <View className="gap-1">
        {label}
        <Text className="text-sm text-muted-foreground">
          {item.kind === 'IMAGES' ? 'Not answered here yet. Add the photos to the visit instead.' : 'Not answered here yet.'}
        </Text>
      </View>
    );

  if (item.kind === 'CHECKBOX') {
    const ticked = value === true;
    return (
      <Pressable
        accessibilityLabel={item.label}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: ticked, disabled: !editable }}
        className="min-h-11 flex-row items-center gap-3"
        disabled={!editable}
        onPress={() => onChange(!ticked)}
      >
        <View className={`h-6 w-6 items-center justify-center rounded-md border ${ticked ? 'border-primary bg-primary' : 'border-border'}`}>
          {ticked ? <CheckIcon size={16} className="text-primary-foreground" /> : null}
        </View>
        <View className="flex-1">{label}</View>
      </Pressable>
    );
  }

  if (item.kind === 'DROPDOWN')
    return (
      <View className="gap-2">
        {label}
        <View accessibilityRole="radiogroup" className="gap-2">
          {item.options.map((option) => {
            const chosen = value === option;
            return (
              <Pressable
                accessibilityLabel={option}
                accessibilityRole="radio"
                accessibilityState={{ selected: chosen, disabled: !editable }}
                className={`min-h-11 justify-center rounded-xl border px-4 py-2 ${chosen ? 'border-primary bg-primary/10' : 'border-border'}`}
                disabled={!editable}
                key={option}
                // A second press on the choice takes it away again.
                onPress={() => onChange(chosen ? '' : option)}
              >
                <Text className={`text-sm ${chosen ? 'font-semibold text-primary' : 'text-foreground'}`}>{option}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    );

  const long = item.kind === 'LONG_ANSWER';
  return (
    <View className="gap-1">
      {label}
      <View className="flex-row items-center gap-2">
        <TextInput
          accessibilityLabel={item.label}
          className={`flex-1 rounded-xl border border-border bg-background px-4 py-3 text-foreground ${long ? 'min-h-24' : ''}`}
          editable={editable}
          keyboardType={item.kind === 'NUMBER' ? 'decimal-pad' : item.kind === 'DATE' ? 'numbers-and-punctuation' : 'default'}
          maxLength={item.kind === 'NUMBER' ? 20 : item.kind === 'DATE' ? 10 : MAX_ANSWER_TEXT}
          multiline={long}
          onChangeText={onChange}
          placeholder={item.kind === 'DATE' ? 'YYYY-MM-DD' : undefined}
          placeholderTextColor={theme.mutedForeground}
          textAlignVertical={long ? 'top' : 'center'}
          value={typeof value === 'string' ? value : ''}
        />
        {item.kind === 'DATE' && editable ? (
          <Pressable
            accessibilityLabel={`${item.label}: today`}
            accessibilityRole="button"
            className="min-h-11 justify-center rounded-xl border border-border px-3"
            onPress={() => onChange(texasToday())}
          >
            <Text className="text-sm font-semibold text-foreground">Today</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/**
 * One of the visit's checklists, to fill in (the office, 2026-12-28: "how
 * about the checklists?"). The questions are the office's, in its order; each
 * takes what its kind takes, as the office's own window does. Pictures and a
 * signature have nowhere to be kept yet, and say so.
 *
 * Save sends the whole checklist as it stands here. Nothing in it is required
 * to complete the visit: a starred question is the office's wish, and Complete
 * Visit only reminds.
 */
export function VisitChecklistSheet({
  fill,
  editable,
  busy,
  error,
  onClose,
  onSave,
}: {
  /** Null while no checklist is open. */
  fill: VisitChecklistFill | null;
  /** Only while the visit runs. */
  editable: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (answers: ChecklistAnswer[]) => void;
}) {
  const [draft, setDraft] = useState<ChecklistDraft>({});
  const [problem, setProblem] = useState<string | null>(null);
  const openId = fill?.checklist.id ?? null;
  // Its boxes start from what was saved, each time one is opened.
  useEffect(() => {
    if (fill) setDraft(draftOfAnswers(fill));
    setProblem(null);
    // Only on opening: a save's answer must not wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  const save = () => {
    if (!fill) return;
    const { answers, problem: wrong } = answersOfDraft(fill.checklist.items, draft);
    setProblem(wrong);
    if (!wrong) onSave(answers);
  };

  return (
    <BottomSheet className="max-h-[92%]" onClose={onClose} visible={fill !== null}>
      <ScrollView contentContainerStyle={{ gap: 16 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View className="gap-1">
          <Text className="text-lg font-bold text-foreground">{fill?.checklist.name ?? 'Checklist'}</Text>
          {fill?.savedAt ? <Text className="text-xs text-muted-foreground">Last saved{fill.savedBy ? ` by ${fill.savedBy}` : ''}.</Text> : null}
          {!editable ? <Text className="text-sm text-muted-foreground">It can be filled in while the visit is in progress.</Text> : null}
        </View>

        {(fill?.checklist.items ?? []).map((item, index) => (
          <Line
            editable={editable && !busy}
            item={item}
            key={`${index}-${item.label}`}
            onChange={(next) => setDraft((current) => ({ ...current, [index]: next }))}
            value={draft[index]}
          />
        ))}

        {problem || error ? (
          <Text accessibilityRole="alert" className="text-sm text-destructive">
            {problem ?? error}
          </Text>
        ) : null}

        <View className="gap-3">
          {editable ? <Button busy={busy} busyLabel="Saving…" label="Save checklist" onPress={save} /> : null}
          <Button disabled={busy} label={editable ? 'Cancel' : 'Close'} onPress={onClose} variant="secondary" />
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
