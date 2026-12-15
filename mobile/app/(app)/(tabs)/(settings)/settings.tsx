import { useEffect, useMemo, useState } from 'react';
import Constants from 'expo-constants';
import * as Location from 'expo-location';
import { router } from 'expo-router';
import { OFFICE_HOURS_TEXT } from '@texasrenters/shared';
import { useColorScheme } from 'nativewind';
import {
  BellIcon,
  ChevronRightIcon,
  DatabaseIcon,
  HardDriveIcon,
  HelpCircleIcon,
  HomeIcon,
  InfoIcon,
  LogOutIcon,
  MoonIcon,
  Trash2Icon,
  UserIcon,
  WifiIcon,
  MapPinIcon,
  NavigationIcon,
  WrenchIcon,
} from 'lucide-react-native';
import {
  Alert,
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  View,
} from 'react-native';

import {
  isShiftTrackingActive,
  startShiftTracking,
  stopShiftTracking,
} from '@/src/location/shift-tracking';
import {
  useCurrentUser,
  useSignOut,
  useTechnicianHome,
  useUploads,
} from '@/src/features/queries';
import { clearLocalRecordings } from '@/src/media/local-recordings';
import { clearLocalSnapshots } from '@/src/media/local-snapshots';
import { useDemoStore } from '@/src/stores/demo.store';
import { clearCacheBlockedMessage, unsentLocalEvidence } from '@/src/utils/clear-cache-guard';
import { useNetworkStore } from '@/src/stores/network.store';
import { usePreferencesStore } from '@/src/stores/preferences.store';
import { registerIcons } from '@/src/lib/icons';
import { useThemeColors } from '@/src/lib/theme-colors';
import { GroupLabel } from '@/src/components/ui';

registerIcons(
  BellIcon,
  ChevronRightIcon,
  DatabaseIcon,
  HardDriveIcon,
  HelpCircleIcon,
  HomeIcon,
  InfoIcon,
  LogOutIcon,
  MapPinIcon,
  MoonIcon,
  NavigationIcon,
  Trash2Icon,
  UserIcon,
  WifiIcon,
  WrenchIcon,
);

/**
 * `ALLOWED` is Android's whole answer: the build has no "all the time" to
 * offer there (2026-12-16), and the recording runs on "while using" alone.
 */
type LocationAccess = 'ALWAYS' | 'ALLOWED' | 'WHILE_USING' | 'OFF';

/**
 * What the phone allows, read again whenever the app comes back -- which is
 * exactly when somebody returns from changing it in the system settings.
 */
function useLocationAccess() {
  const [access, setAccess] = useState<LocationAccess | null>(null);
  useEffect(() => {
    const read = () => {
      void Promise.all([
        Location.getForegroundPermissionsAsync().catch(() => null),
        Location.getBackgroundPermissionsAsync().catch(() => null),
      ]).then(([foreground, background]) =>
        setAccess(
          background?.granted
            ? 'ALWAYS'
            : foreground?.granted
              ? Platform.OS === 'android'
                ? 'ALLOWED'
                : 'WHILE_USING'
              : 'OFF',
        ),
      );
    };
    read();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') read();
    });
    return () => subscription.remove();
  }, []);
  return access;
}

// States the answer and where to change it, never which answer to give: App
// Review rejects copy that steers a permission choice (guideline 5.1.1(iv)).
const LOCATION_ACCESS_DESCRIPTION: Record<LocationAccess, string> = {
  ALWAYS: 'Allowed all the time',
  ALLOWED: 'Allowed',
  WHILE_USING: 'Only while using the app. Tap to change it in Settings',
  OFF: 'Not allowed. Tap to change it in Settings',
};

export default function SettingsScreen() {
  // Recording is automatic now, so this switch is a pause rather than a start.
  // It still reads the OS on mount: the Android service can be stopped from its
  // own notification, and a switch that disagreed with the notification would
  // be worse than no switch at all.
  const locationPaused = usePreferencesStore((state) => state.locationPaused);
  const home = useTechnicianHome();
  const setLocationPaused = usePreferencesStore((state) => state.setLocationPaused);
  const [recording, setRecording] = useState(!locationPaused);
  const [shiftBusy, setShiftBusy] = useState(false);
  const locationAccess = useLocationAccess();
  const locationAllowed = locationAccess === 'ALWAYS' || locationAccess === 'ALLOWED';
  const setLocationNoticeSeen = usePreferencesStore((state) => state.setLocationNoticeSeen);
  useEffect(() => {
    void isShiftTrackingActive().then(setRecording);
  }, []);
  const user = useCurrentUser();
  const uploads = useUploads();
  const signOut = useSignOut();
  const { colorScheme, setColorScheme } = useColorScheme();
  const themePreference = usePreferencesStore((state) => state.themePreference);
  const setThemePreference = usePreferencesStore((state) => state.setThemePreference);
  const notificationsEnabled = usePreferencesStore((state) => state.notificationsEnabled);
  const setNotificationsEnabled = usePreferencesStore((state) => state.setNotificationsEnabled);
  const autoUpload = usePreferencesStore((state) => state.autoUpload);
  const setAutoUpload = usePreferencesStore((state) => state.setAutoUpload);
  const wifiOnlyUploads = usePreferencesStore((state) => state.wifiOnlyUploads);
  const setWifiOnlyUploads = usePreferencesStore((state) => state.setWifiOnlyUploads);
  const isMetered = useNetworkStore((state) => state.isMetered);
  const clearLocalEvidence = useDemoStore((state) => state.clearLocalEvidence);
  // The photographs Clear Local Cache would delete with everything else.
  const snapshots = useDemoStore((state) => state.snapshots);
  const [darkModeEnabled, setDarkModeEnabled] = useState(colorScheme === 'dark');
  const appName = Constants.expoConfig?.name ?? 'TexasRenters Inspect';
  const appVersion = Constants.expoConfig?.version ?? '0.1.0';

  useEffect(() => {
    setDarkModeEnabled(colorScheme === 'dark');
  }, [colorScheme]);

  const localStorageMb = useMemo(
    () =>
      (uploads.data ?? [])
        .filter((item) => item.status !== 'COMPLETED')
        .reduce((total, item) => total + item.estimatedSizeMb, 0),
    [uploads.data],
  );
  const draftRecordings = useDemoStore((state) => state.draftRecordings);
  const unsent = useMemo(
    () =>
      unsentLocalEvidence({
        uploads: uploads.data ?? [],
        snapshots: snapshots ?? [],
        waitingTakes: draftRecordings ?? [],
      }),
    [uploads.data, snapshots, draftRecordings],
  );
  const pendingUploads = unsent.videos;

  const handleDarkModeChange = (enabled: boolean) => {
    setDarkModeEnabled(enabled);
    const preference = enabled ? 'dark' : 'light';
    setThemePreference(preference);
    setColorScheme(preference);
  };

  const handleLogout = () => {
    Alert.alert('Sign Out', 'Any pending uploads remain safely queued on this device.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: () => {
          signOut.mutate(undefined, { onSuccess: () => router.replace('/login') });
        },
      },
    ]);
  };

  const handleClearCache = () => {
    const blocked = clearCacheBlockedMessage(unsent);
    if (blocked) {
      Alert.alert(
        'Not Sent Yet',
        blocked,
        // The Upload Center lists recordings only, so it is offered only for them.
        unsent.videos
          ? [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Upload Center', onPress: () => router.push('/uploads') },
            ]
          : [{ text: 'OK', style: 'cancel' }],
      );
      return;
    }
    Alert.alert(
      'Clear Local Cache',
      'Remove local copies of evidence that has already been uploaded? Server evidence is not deleted.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => {
            clearLocalRecordings();
            clearLocalSnapshots();
            clearLocalEvidence();
            Alert.alert('Cache Cleared', 'Uploaded evidence remains available from TexasRenters.');
          },
        },
      ],
    );
  };

  const handleStorageUsage = () =>
    Alert.alert(
      'Storage Usage',
      `${localStorageMb.toFixed(1)} MB is currently retained for pending room evidence.`,
    );
  const handleHelp = () =>
    Alert.alert(
      'Help & Documentation',
      'If an inspection, room, or floor plan is missing, contact your TexasRenters administrator.',
    );
  const handleAbout = () =>
    Alert.alert(
      `About ${appName}`,
      `Version ${appVersion}\n\nSecure property evidence capture for authorized TexasRenters technicians.\n\n© ${new Date().getFullYear()} TexasRenters.`,
    );

  const toggleShift = async (next: boolean) => {
    if (shiftBusy) return;
    setShiftBusy(true);
    try {
      // The preference is what `ShiftAutoStart` watches, so it is set first and
      // in both directions. Starting is then done here as well rather than left
      // to that effect, because this is the one moment somebody is looking at
      // the screen and can be told why it did not work.
      setLocationPaused(!next);
      // The switch says what it records, right above it, and turning it on is
      // the answer the notice would have asked for: it is not shown on top.
      if (next) setLocationNoticeSeen(true);

      if (!next) {
        await stopShiftTracking();
        setRecording(false);
        return;
      }
      const result = await startShiftTracking();
      setRecording(result.started);
      if (result.started) {
        // Said plainly rather than left to be discovered. Foreground-only now
        // means the background recording could not start at all, which is a
        // build problem rather than a setting -- and it loses every drive.
        if (result.mode === 'FOREGROUND_ONLY')
          Alert.alert(
            'Recording only while the app is on screen',
            'This build of the app could not start recording in the background, so recording stops whenever the app is minimised — including while you are driving. Ask the office for the current build.',
          );
        return;
      }
      // Not a failure: nothing is recorded outside office hours, and the switch
      // stays on so it starts by itself when the app is opened inside them.
      if (result.reason === 'OFF_HOURS') {
        Alert.alert(
          'Outside office hours',
          `Your location is shared only during office hours: ${OFFICE_HOURS_TEXT}, Texas time. Never on weekends or holidays. It starts again by itself when you open the app during office hours.`,
        );
        return;
      }
      // Named, not generic. "Location unavailable" sends somebody to the wrong
      // settings screen; each of these is fixed in a different place.
      Alert.alert(
        'Could not start your shift',
        result.reason === 'UNSUPPORTED'
          ? 'This build of the app cannot record location. Ask the office for the current build, then try again.'
          : result.reason === 'UNAVAILABLE'
            ? 'Location services are switched off for this device. Turn them on in the system settings and try again.'
            : 'TexasRenters Inspect needs location access to record your shift. Allow it in the app’s settings and try again.',
      );
    } finally {
      setShiftBusy(false);
    }
  };

  return (
    // The scroll view is the screen, so the large title collapses into the bar
    // as it scrolls.
    <ScrollView
        className="flex-1 bg-background"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 24 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="mx-5 mt-5 flex-row items-center gap-4 rounded-2xl bg-card p-5">
          <View className="h-14 w-14 items-center justify-center rounded-full bg-primary/10">
            <UserIcon size={24} className="text-primary" />
          </View>
          <View className="min-w-0 flex-1">
            <Text numberOfLines={1} className="text-base font-bold text-foreground">
              {user.data?.name ?? 'Inspection technician'}
            </Text>
            <Text numberOfLines={1} className="text-sm text-muted-foreground">
              {user.data?.roleLabel ?? 'Authorized technician'}
            </Text>
            <Text className="mt-0.5 text-xs text-muted-foreground">Secure mobile account</Text>
          </View>
        </View>

        <GroupLabel>Shift</GroupLabel>
        <View className="mx-5 overflow-hidden rounded-2xl bg-card">
          {/* On by default, because it now starts with the app rather than
              waiting to be switched on. Left here so it can be switched off --
              a day off, an errand, a handset shared with family -- and because
              a technician should be able to see it, not just be told about it
              once. The Android notification stays up the whole time it runs. */}
          <SettingSwitchRow
            icon={MapPinIcon}
            iconClassName="text-chart-2"
            iconBackground="bg-chart-2/15"
            title="Share my location"
            description={`Records your location for dispatch during office hours only (${OFFICE_HOURS_TEXT}) — on the road and at every visit, with the app minimised too. Never on weekends or holidays.`}
            value={recording}
            onValueChange={(next) => void toggleShift(next)}
          />
          {/* Recording carries on in the background with location allowed only
              while using the app. On iPhone "all the time" is what lets the
              phone restart it after the system closes the app -- so it is
              shown, and one tap from being fixed. Android has no such answer
              in this build, so "Allowed" is all it can say there. */}
          <SettingLinkRow
            icon={NavigationIcon}
            iconClassName={locationAllowed ? 'text-chart-2' : 'text-destructive'}
            iconBackground={locationAllowed ? 'bg-chart-2/15' : 'bg-destructive/15'}
            title="Location access"
            description={locationAccess ? LOCATION_ACCESS_DESCRIPTION[locationAccess] : 'Checking…'}
            onPress={() => void Linking.openSettings()}
          />
          {/* Beside the location switch, where it has always been. It no longer
              sets where the day starts -- routes start at the office since
              2026-10-22 -- so it says only what is stored, and a stale address
              is visible without opening the screen. */}
          <SettingLinkRow
            icon={HomeIcon}
            iconClassName="text-chart-1"
            iconBackground="bg-chart-1/15"
            title="Home address"
            description={home.data?.address ?? 'Not set'}
            last
            onPress={() => router.push('/home-address')}
          />
        </View>

        <GroupLabel>Preferences</GroupLabel>
        <View className="mx-5 overflow-hidden rounded-2xl bg-card">
          <SettingSwitchRow
            icon={BellIcon}
            iconClassName="text-chart-4"
            iconBackground="bg-chart-4/15"
            title="Notifications"
            description="Inspection reminders and new assignment alerts"
            value={notificationsEnabled}
            onValueChange={setNotificationsEnabled}
          />
          {/* Named "Automatic upload", not "Background upload": the queue runs
              only while the app is in the foreground. There is no background
              task, and promising one would cost a technician their evidence. */}
          <SettingSwitchRow
            icon={HardDriveIcon}
            iconClassName="text-chart-3"
            iconBackground="bg-chart-3/15"
            title="Automatic Upload"
            description={
              autoUpload
                ? 'Send queued evidence while the app is open'
                : pendingUploads > 0
                  ? `Off · ${pendingUploads} upload${pendingUploads === 1 ? '' : 's'} waiting on this device`
                  : 'Off · evidence stays on this device until you turn this on'
            }
            value={autoUpload}
            onValueChange={setAutoUpload}
          />
          <SettingSwitchRow
            icon={WifiIcon}
            iconClassName="text-chart-2"
            iconBackground="bg-chart-2/10"
            title="Wi-Fi Only Uploads"
            description={
              !wifiOnlyUploads
                ? 'Upload over Wi-Fi or mobile data'
                : isMetered
                  ? 'On · paused, this connection is metered'
                  : 'On · uploads wait for an unmetered connection'
            }
            value={wifiOnlyUploads}
            onValueChange={setWifiOnlyUploads}
          />
          <SettingSwitchRow
            icon={MoonIcon}
            iconClassName="text-primary"
            iconBackground="bg-primary/10"
            title="Dark Mode"
            description={
              themePreference === 'system'
                ? `Following system · currently ${colorScheme === 'dark' ? 'dark' : 'light'}`
                : darkModeEnabled
                  ? 'Dark mode on'
                  : 'Light mode on'
            }
            value={darkModeEnabled}
            onValueChange={handleDarkModeChange}
            last
          />
        </View>

        <GroupLabel>Data &amp; Storage</GroupLabel>
        <View className="mx-5 overflow-hidden rounded-2xl bg-card">
          <SettingLinkRow
            icon={DatabaseIcon}
            iconClassName="text-chart-2"
            iconBackground="bg-chart-2/15"
            title="Diagnostics"
            // The tester guide tells technicians to send "Copy diagnostics"
            // from this screen, so the description points at where it lives.
            description="Upload status, connectivity, and Copy diagnostics"
            onPress={() => router.push('/diagnostics')}
          />
          <SettingLinkRow
            icon={Trash2Icon}
            iconClassName="text-destructive"
            iconBackground="bg-destructive/10"
            title="Clear Local Cache"
            description="Free up storage, keep pending uploads"
            onPress={handleClearCache}
          />
          <SettingLinkRow
            icon={WrenchIcon}
            iconClassName="text-muted-foreground"
            iconBackground="bg-muted"
            title="Storage Usage"
            description={`${localStorageMb.toFixed(1)} MB retained locally`}
            onPress={handleStorageUsage}
            last
          />
        </View>

        <GroupLabel>Support</GroupLabel>
        <View className="mx-5 overflow-hidden rounded-2xl bg-card">
          <SettingLinkRow
            icon={HelpCircleIcon}
            iconClassName="text-chart-4"
            iconBackground="bg-chart-4/15"
            title="Help & Documentation"
            description="Inspection guides and best practices"
            onPress={handleHelp}
          />
          <SettingLinkRow
            icon={InfoIcon}
            iconClassName="text-muted-foreground"
            iconBackground="bg-muted"
            title="About"
            description={`${appName} v${appVersion}`}
            onPress={handleAbout}
            last
          />
        </View>

        <Pressable
          className="mx-5 mt-8 flex-row items-center gap-3 rounded-2xl border border-destructive/20 bg-card p-4 active:scale-[0.98]"
          onPress={handleLogout}
          disabled={signOut.isPending}
        >
          <LogOutIcon size={20} className="text-destructive" />
          <Text className="text-base font-semibold text-destructive">
            {signOut.isPending ? 'Signing out…' : 'Sign Out'}
          </Text>
        </Pressable>
      </ScrollView>
  );
}

type IconComponent = typeof BellIcon;

function SettingSwitchRow({
  icon: Icon,
  iconClassName,
  iconBackground,
  title,
  description,
  value,
  onValueChange,
  last = false,
}: {
  icon: IconComponent;
  iconClassName: string;
  iconBackground: string;
  title: string;
  description: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  last?: boolean;
}) {
  const theme = useThemeColors();
  return (
    <View
      className={`min-h-14 flex-row items-center gap-3 px-4 py-3.5 ${
        last ? '' : 'border-b border-border'
      }`}
    >
      <View className={`h-9 w-9 items-center justify-center rounded-lg ${iconBackground}`}>
        <Icon size={18} className={iconClassName} />
      </View>
      {/* The title and description are read by the Switch's own label below.
          Hiding them here stops VoiceOver stopping three times on one row. */}
      <View importantForAccessibility="no-hide-descendants" className="min-w-0 flex-1">
        <Text className="text-sm font-semibold text-foreground">{title}</Text>
        <Text className="mt-0.5 text-xs text-muted-foreground">{description}</Text>
      </View>
      <Switch
        // These descriptions are stateful ("On · paused, this connection is
        // metered"), so carrying them into the label is what makes the toggle
        // comprehensible without sight.
        accessibilityLabel={`${title}. ${description}`}
        accessibilityRole="switch"
        accessibilityState={{ checked: value }}
        value={value}
        onValueChange={onValueChange}
        // Was `#14967d` on, which is `--chart-2` — so the app's toggles were
        // the one control not using the brand colour, and they used the same
        // pair in both themes. The off track is `--input`, the token that
        // already carries the 3:1 a control boundary needs.
        trackColor={{ false: theme.input, true: theme.primary }}
        // Fixed `#fff` sat at 1.9:1 on dark mode's bright teal, so a switch that
        // was on looked like a switch with no thumb. `card` contrasts with the
        // track in both themes.
        thumbColor={theme.card}
      />
    </View>
  );
}

function SettingLinkRow({
  icon: Icon,
  iconClassName,
  iconBackground,
  title,
  description,
  onPress,
  last = false,
}: {
  icon: IconComponent;
  iconClassName: string;
  iconBackground: string;
  title: string;
  description: string;
  onPress: () => void;
  last?: boolean;
}) {
  return (
    <Pressable
      // One stop per row, reading title then description, instead of three.
      accessibilityLabel={`${title}. ${description}`}
      accessibilityRole="button"
      className={`min-h-14 flex-row items-center gap-3 px-4 py-3.5 active:opacity-60 ${
        last ? '' : 'border-b border-border'
      }`}
      onPress={onPress}
    >
      <View className={`h-9 w-9 items-center justify-center rounded-lg ${iconBackground}`}>
        <Icon size={18} className={iconClassName} />
      </View>
      <View importantForAccessibility="no-hide-descendants" className="min-w-0 flex-1">
        <Text className="text-sm font-semibold text-foreground">{title}</Text>
        <Text className="mt-0.5 text-xs text-muted-foreground">{description}</Text>
      </View>
      <ChevronRightIcon size={16} className="text-muted-foreground" />
    </Pressable>
  );
}
