import { MAX_VISIT_NOTE_TEXT, VISIT_PHOTO_STAGES, VISIT_PHOTO_STAGE_LABEL, type VisitPhotoStage } from '@texasrenters/shared';
import { CameraIcon, XIcon } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/src/components/BottomSheet';
import { Button } from '@/src/components/ui';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { takeVisitPhoto } from '@/src/media/take-visit-photo';
import { draftHasContent, newVisitNoteId, newVisitPhotoKey, type DraftEntry, type DraftPhoto } from '@/src/utils/visit-work';

registerIcons(CameraIcon, XIcon);

/** Before, During or After: which of them the next photograph is. */
export function StageChips({ value, onChange }: { value: VisitPhotoStage; onChange: (stage: VisitPhotoStage) => void }) {
  return (
    <View accessibilityRole="radiogroup" className="flex-row gap-2">
      {VISIT_PHOTO_STAGES.map((stage) => {
        const chosen = stage === value;
        return (
          <Pressable
            accessibilityLabel={`${VISIT_PHOTO_STAGE_LABEL[stage]} photo`}
            accessibilityRole="radio"
            accessibilityState={{ selected: chosen }}
            className={`min-h-11 flex-1 items-center justify-center rounded-xl border ${chosen ? 'border-primary bg-primary/10' : 'border-border'}`}
            key={stage}
            onPress={() => onChange(stage)}
          >
            <Text className={`text-sm font-semibold ${chosen ? 'text-primary' : 'text-muted-foreground'}`}>{VISIT_PHOTO_STAGE_LABEL[stage]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Photographs taken and not sent yet, each with its stage and a way to take it off. */
export function DraftPhotoRow({ photos, onRemove }: { photos: readonly DraftPhoto[]; onRemove?: (key: string) => void }) {
  if (!photos.length) return null;
  return (
    <View className="flex-row flex-wrap gap-2">
      {photos.map((photo, index) => (
        <View className="h-20 w-20 overflow-hidden rounded-xl bg-muted" key={photo.idempotencyKey}>
          <Image
            accessibilityLabel={`${VISIT_PHOTO_STAGE_LABEL[photo.stage]} photo ${index + 1}, not sent yet`}
            className="h-20 w-20"
            resizeMode="cover"
            source={{ uri: photo.uri }}
          />
          <View className="absolute bottom-0 left-0 right-0 bg-black/55 px-1 py-0.5">
            <Text className="text-center text-[10px] font-semibold text-white">{VISIT_PHOTO_STAGE_LABEL[photo.stage]}</Text>
          </View>
          {onRemove ? (
            <Pressable
              accessibilityLabel={`Remove photo ${index + 1}`}
              accessibilityRole="button"
              className="absolute right-0 top-0 h-7 w-7 items-center justify-center rounded-bl-xl bg-black/55"
              hitSlop={8}
              onPress={() => onRemove(photo.idempotencyKey)}
            >
              <XIcon size={14} color="#ffffff" />
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/**
 * A new entry on a running work order's visit (the office, 2026-12-28: "there
 * is note and submit photos feature, while doing the job"): some words, some
 * photographs, or both, as one of Jobber's notes is.
 *
 * Each photograph is taken with the camera here and marked Before, During or
 * After as it is taken. Nothing is sent until Save; Save hands the whole entry
 * to the screen, which sends it and keeps whatever could not go.
 */
export function VisitEntrySheet({
  visible,
  startWithCamera,
  firstStage,
  room,
  onClose,
  onSave,
}: {
  visible: boolean;
  /** Opened by "Add photo": the camera comes up at once. */
  startWithCamera: boolean;
  /** The stage offered for its first photograph. */
  firstStage: VisitPhotoStage;
  /** How many more photographs the visit can hold. */
  room: number;
  onClose: () => void;
  onSave: (draft: DraftEntry) => void;
}) {
  const theme = useThemeColors();
  const [text, setText] = useState('');
  const [photos, setPhotos] = useState<DraftPhoto[]>([]);
  const [stage, setStage] = useState<VisitPhotoStage>(firstStage);
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const stageNow = useRef(stage);
  stageNow.current = stage;

  const take = async () => {
    if (opening) return;
    setProblem(null);
    setOpening(true);
    try {
      const taken = await takeVisitPhoto();
      if (taken) setPhotos((current) => [...current, { ...taken, idempotencyKey: newVisitPhotoKey(), stage: stageNow.current }]);
    } catch (caught) {
      setProblem(caught instanceof Error && caught.message ? caught.message : 'The camera could not be opened.');
    } finally {
      setOpening(false);
    }
  };

  // A fresh entry each time it opens; "Add photo" goes straight to the camera.
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => {
    if (!visible) return;
    setText('');
    setPhotos([]);
    setStage(firstStage);
    setProblem(null);
    if (startWithCamera) void takeRef.current();
    // Only on opening: the stage offered must not reset the entry while it is being written.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const full = photos.length >= room;
  const draft = { text, photos };

  return (
    <BottomSheet className="max-h-[92%]" onClose={onClose} visible={visible}>
      <ScrollView contentContainerStyle={{ gap: 16 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Text className="text-lg font-bold text-foreground">Add to this visit</Text>

        <View className="gap-1">
          <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground" nativeID="visit-entry-note">
            Note
          </Text>
          <TextInput
            accessibilityLabel="Note, optional"
            accessibilityLabelledBy="visit-entry-note"
            className="min-h-24 rounded-xl border border-border bg-background px-4 py-3 text-foreground"
            maxLength={MAX_VISIT_NOTE_TEXT}
            multiline
            onChangeText={setText}
            placeholder="What you found, what you did…"
            placeholderTextColor={theme.mutedForeground}
            textAlignVertical="top"
            value={text}
          />
        </View>

        <View className="gap-2">
          <Text className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Photos</Text>
          <StageChips onChange={setStage} value={stage} />
          <DraftPhotoRow onRemove={(key) => setPhotos((current) => current.filter((photo) => photo.idempotencyKey !== key))} photos={photos} />
          <Button
            busy={opening}
            busyLabel="Opening the camera…"
            disabled={full}
            icon={<CameraIcon size={16} className="text-foreground" />}
            label={`Take ${VISIT_PHOTO_STAGE_LABEL[stage].toLowerCase()} photo`}
            onPress={() => void take()}
            variant="secondary"
          />
          {full ? <Text className="text-xs text-muted-foreground">This visit holds no more photos.</Text> : null}
        </View>

        {problem ? (
          <Text accessibilityRole="alert" className="text-sm text-destructive">
            {problem}
          </Text>
        ) : null}

        <View className="gap-3">
          <Button
            disabled={!draftHasContent(draft) || opening}
            label="Save"
            onPress={() => onSave({ id: newVisitNoteId(), text: text.trim(), photos })}
          />
          <Button label="Cancel" onPress={onClose} variant="secondary" />
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
