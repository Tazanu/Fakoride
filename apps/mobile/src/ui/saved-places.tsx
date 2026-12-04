/**
 * Home and Work, on the account screen.
 *
 * The home screen's shortcuts set them with a tap and move them with a long
 * press — but a long press is something nobody discovers, and there was no
 * way at all to forget one. Here both are plain buttons.
 */

import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { places, type PlaceKind, type SavedPlace } from "@/api/rider";
import { BriefcaseIcon, HouseIcon } from "@/ui/icons";
import { S } from "@/content/strings";
import { useT } from "@/ui/i18n";
import { palette, radius, space, touch, type } from "@/theme";

const c = palette("light");

export function SavedPlaces() {
  const router = useRouter();
  const t = useT();
  const [saved, setSaved] = useState<SavedPlace[]>([]);
  const [busy, setBusy] = useState<PlaceKind | null>(null);

  useFocusEffect(
    useCallback(() => {
      void places
        .mine()
        .then((r) => setSaved(r.places))
        .catch(() => undefined);
    }, []),
  );

  function change(kind: PlaceKind) {
    const place = saved.find((p) => p.kind === kind);
    router.push({
      pathname: "/(rider)/pick",
      params: {
        mode: "save",
        kind,
        ...(place ? { startLat: String(place.lat), startLng: String(place.lng) } : {}),
      },
    });
  }

  async function forget(kind: PlaceKind) {
    setBusy(kind);
    try {
      await places.remove(kind);
      setSaved((all) => all.filter((p) => p.kind !== kind));
    } catch {
      // Nothing changed; the row still shows it, which is the truth.
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.label}>{t(S.account.savedPlaces)}</Text>
      {(["HOME", "WORK"] as PlaceKind[]).map((kind) => {
        const place = saved.find((p) => p.kind === kind);
        return (
          <View key={kind} style={styles.row}>
            <View style={styles.icon}>
              {kind === "HOME" ? (
                <HouseIcon size={18} color={c.actionText} weight="fill" />
              ) : (
                <BriefcaseIcon size={18} color={c.actionText} weight="fill" />
              )}
            </View>
            <View style={styles.grow}>
              <Text style={styles.name}>{t(kind === "HOME" ? S.home.home : S.home.work)}</Text>
              <Text style={styles.place} numberOfLines={1}>
                {place ? place.label : t(S.account.notSet)}
              </Text>
            </View>
            <Pressable onPress={() => change(kind)} accessibilityRole="button" hitSlop={8} style={styles.action}>
              <Text style={styles.change}>{t(place ? S.account.changePlace : S.account.setPlace)}</Text>
            </Pressable>
            {place ? (
              <Pressable
                onPress={() => void forget(kind)}
                disabled={busy === kind}
                accessibilityRole="button"
                hitSlop={8}
                style={styles.action}
              >
                <Text style={styles.remove}>{t(S.account.removePlace)}</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm },
  label: { ...type.label, color: c.inkSoft },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: touch.min,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: c.edge,
    backgroundColor: c.card,
  },
  icon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: c.actionTint,
    alignItems: "center",
    justifyContent: "center",
  },
  grow: { flexGrow: 1, flexShrink: 1 },
  name: { ...type.bodyStrong, color: c.ink },
  place: { ...type.secondary, color: c.muted },
  action: { minHeight: touch.min, justifyContent: "center" },
  change: { ...type.secondaryStrong, color: c.actionText },
  remove: { ...type.secondaryStrong, color: c.danger },
});
