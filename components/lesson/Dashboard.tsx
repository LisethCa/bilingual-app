import { API_ENDPOINTS } from "@/constants/api";
import { useAuth } from "@/contexts/AuthContext";
import { auth, checkAuthState, db } from "@/lib/firebaseConfig";
import { recordLevelCompletions } from "@/services/levelHistoryService";
import { getAllReadings } from "@/services/readingService";
import {
  computeStreak,
  registerDailyConnection,
} from "@/services/streakService";
import {
  currentLevel,
  NEXT_LEVEL_HINT_AT,
  summarizeXp,
  XP,
} from "@/services/xpService";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { signOut } from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
} from "firebase/firestore";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import Toast from "react-native-toast-message";
import "../../assets/css/globalStyles.css";
import GuestSection from "../auth/GuestSection";
import { Character } from "../characters/Characters";
import PurchaseLevel from "../payment/PurchaseLevel";
import { FacebookIcon, FlameIcon, InstagramIcon } from "../ui/SvgIcons";
import { toastConfig } from "../ui/ToastConfig";

interface Level {
  id: string;
  name: string;
  missions: any[];
}

// comingSoon: nivel sin contenido todavía. Se muestra con candado y no se puede comprar.
const availableLevels: { id: LevelId; name: string; comingSoon?: boolean }[] = [
  { id: "A1", name: "A1 - Principiante" },
  { id: "A2", name: "A2 - Básico" },
  { id: "B1", name: "B1 - Intermedio", comingSoon: true },
];

interface ProgressData {
  xp?: number;
  level?: string;
  unlockedLevels?: string[];
  purchasedLevels: { [key: string]: boolean };
  // lecciones de muestra desbloqueadas con cupón gratis, por nivel
  freeLessons?: Record<string, string[]>;
  levelCompletedAt?: Record<string, unknown>;
  completedMissions?: Record<string, string[]>;
  completedLessons?: Record<string, boolean>;
  completedReadings?: Record<string, unknown>;
  levels?: Record<string, { completed: number; total: number }>;
  earnedBadges?: Record<
    string,
    {
      unitId: string;
      unitTitle: string;
      insigniaUrl: string;
      earnedAt: Timestamp;
    }
  >;
  stats: {
    daysStreak: number;
    lastLogin: Timestamp | Date;
    longestStreak: number;
  };
}

type LevelId = "A1" | "A2" | "B1";

export default function Dashboard() {
  const router = useRouter();
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [selectedLevel, setSelectedLevel] = useState<LevelId | null>(null);

  const [paymentModalVisible, setPaymentModalVisible] = useState(false);

  const [progress, setProgress] = useState<ProgressData>({
    xp: 0,
    level: "A1",
    unlockedLevels: ["A1"],
    purchasedLevels: {},
    completedLessons: {},
    levels: {
      A1: { completed: 0, total: 0 },
      A2: { completed: 0, total: 0 },
      B1: { completed: 0, total: 0 },
    },
    stats: {
      daysStreak: 1,
      lastLogin: new Date(),
      longestStreak: 1,
    },
  });

  const [modulesData, setModulesData] = useState<any[]>([]);
  // títulos de las lecciones de muestra (cupón gratis) para mostrarlos en el botón
  const [freeLessonTitles, setFreeLessonTitles] = useState<Record<string, string>>({});
  const freeLessonKey = Object.values(progress.freeLessons || {}).flat().join(",");
  useEffect(() => {
    if (!freeLessonKey) return;
    let cancelled = false;
    Promise.all(
      freeLessonKey.split(",").map(async (id) => {
        const snap = await getDoc(doc(db, "lessons", id)).catch(() => null);
        return [id, (snap?.data()?.title as string) || ""] as const;
      }),
    ).then((pairs) => {
      if (!cancelled) setFreeLessonTitles(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
  }, [freeLessonKey]);
  const [readings, setReadings] = useState<{ id: string; unitId: string }[]>(
    [],
  );
  const xp = useMemo(
    () =>
      summarizeXp(
        modulesData,
        readings,
        progress.completedLessons,
        progress.completedReadings,
      ),
    [
      modulesData,
      readings,
      progress.completedLessons,
      progress.completedReadings,
    ],
  );
  const studying = currentLevel(xp, progress.purchasedLevels);

  // Fecha en que cada nivel comprado llega al 100 % (se muestra en "Mi cuenta")
  useEffect(() => {
    if (!user || loading || modulesData.length === 0) return;
    recordLevelCompletions(
      user.uid,
      xp,
      progress.purchasedLevels,
      progress.levelCompletedAt,
    ).then((marked) => {
      if (marked.length === 0) return;
      setProgress((prev) => ({
        ...prev,
        levelCompletedAt: {
          ...prev.levelCompletedAt,
          ...Object.fromEntries(marked.map((l) => [l, new Date()])),
        },
      }));
    });
  }, [user, loading, xp, progress.purchasedLevels, progress.levelCompletedAt]);

  const syncUnlockedLevels = async () => {
    if (!user) return;

    try {
      const response = await fetch(API_ENDPOINTS.CHECK_LEVEL_ACCESS(user.uid));

      if (response.ok) {
        const data = await response.json();
        if (
          data.unlockedLevels &&
          JSON.stringify(data.unlockedLevels) !==
            JSON.stringify(progress.unlockedLevels)
        ) {
          setProgress((prev) => ({
            ...prev,
            unlockedLevels: data.unlockedLevels,
            purchasedLevels: data.purchasedLevels || {},
          }));

          console.log("Niveles sincronizados:", data.unlockedLevels);
        }
      } else if (response.status === 404) {
        console.log("El usuario no tiene registros de niveles comprados aún.");
      }
    } catch (error) {
      console.warn("Backend dormido o inaccesible, usando datos locales.");
    }
  };

  useEffect(() => {
    if (user) {
      syncUnlockedLevels();

      const interval = setInterval(syncUnlockedLevels, 30000);
      return () => clearInterval(interval);
    }
  }, [user]);

  const capitalizeName = (name: any) => {
    if (!name) return "";

    return name
      .toLowerCase()
      .split(" ")
      .map((word: any) => {
        if (word.length === 0) return word;
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join(" ");
  };

  const updateStreak = async (userProgress: any) => {
    if (!user) {
      console.error("No hay usuario autenticado");
      return {
        daysStreak: 1,
        lastLogin: new Date(),
        longestStreak: 1,
      };
    }

    try {
      const updated = await registerDailyConnection(
        user.uid,
        userProgress.stats,
      );
      if (updated) return updated;
    } catch (error) {
      console.error("Error updating streak:", error);
    }
    return computeStreak(userProgress.stats);
  };

  const loadProgress = async () => {
    if (!user) return;

    try {
      const progressRef = doc(db, "userProgress", user.uid);
      let progressSnap = await getDoc(progressRef);

      if (!progressSnap.exists()) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        progressSnap = await getDoc(progressRef);
      }

      if (progressSnap.exists()) {
        const userProgress = progressSnap.data();
        await loadHeavyData(userProgress);
      } else {
        const newUserProgress = await createNewUserProgress(user.uid);
        await loadHeavyData(newUserProgress);
      }
    } catch (error) {
      console.error("Error loading progress:", error);
      setLoading(false);
    }
  };

  const loadHeavyData = async (userProgress: any) => {
    try {
      const [modulesSnapshot, streak, allReadings] = await Promise.all([
        getDocs(collection(db, "modules")),
        updateStreak(userProgress),
        getAllReadings().catch(() => []),
      ]);
      setReadings(allReadings);

      setModulesData(modulesSnapshot.docs.map((doc) => doc.data()));

      setProgress((prev) => ({
        ...prev,
        xp: userProgress.xp || 0,
        completedLessons: userProgress.completedLessons || {},
        completedReadings: userProgress.completedReadings || {},
        purchasedLevels: userProgress.purchasedLevels || {},
        freeLessons: userProgress.freeLessons || {},
        levelCompletedAt: userProgress.levelCompletedAt || {},
        earnedBadges: userProgress.earnedBadges || {},
        // antes no se copiaba: la pantalla mostraba siempre "1 días de racha"
        stats: streak,
      }));
    } catch (error) {
      console.error("Error loading heavy data:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const initializeDashboard = async () => {
      if (!user) {
        setLoading(false);
        return;
      }

      try {
        const isValidSession = await checkAuthState();
        if (!isValidSession) {
          router.replace("/login");
          return;
        }

        await loadProgress();
      } catch (error) {
        console.error("Initialization error:", error);
      } finally {
        setLoading(false);
      }
    };

    initializeDashboard();
  }, [user]);

  const createNewUserProgress = async (userId: string) => {
    try {
      const modulesSnapshot = await getDocs(collection(db, "modules"));

      let totalLessons = { A1: 0, A2: 0, B1: 0 };
      modulesSnapshot.forEach((doc) => {
        Object.entries(doc.data().units || {}).forEach(
          ([unitId, unit]: [string, any]) => {
            // Usamos startsWith para detectar el nivel en el ID de la unidad
            if (unitId.includes("A1_"))
              totalLessons.A1 += unit.lessons?.length || 0;
            else if (unitId.includes("A2_"))
              totalLessons.A2 += unit.lessons?.length || 0;
            else if (unitId.includes("B1_"))
              totalLessons.B1 += unit.lessons?.length || 0;
          },
        );
      });
      const newProgressData = {
        xp: 0,
        level: "A1",
        unlockedLevels: ["A1"],
        purchasedLevels: {},
        completedLessons: {},
        levels: {
          A1: { completed: 0, total: totalLessons.A1 },
          A2: { completed: 0, total: totalLessons.A2 },
          B1: { completed: 0, total: totalLessons.B1 },
        },
        stats: {
          daysStreak: 1,
          lastLogin: new Date(),
          longestStreak: 1,
        },
      };
      await setDoc(doc(db, "userProgress", userId), newProgressData);
      return newProgressData;
    } catch (error) {
      console.error("Error creating user progress:", error);
      throw error;
    }
  };

  const handleBuyLevel = (levelId: LevelId) => {
    if (!user) {
      Toast.show({
        type: "error",
        text1: "Inicia sesión requerido",
        text2: "Por favor inicia sesión para comprar niveles",
        topOffset: 60,
        visibilityTime: 4000,
      });
      return;
    }

    setSelectedLevel(levelId);
    setPaymentModalVisible(true);

    wakeUpBackend();
  };

  // Función para despertar el backend
  const wakeUpBackend = async () => {
    try {
      console.log("⏰ Waking up backend...");
      const response = await fetch(API_ENDPOINTS.WAKE_UP, {
        method: "GET",
        signal: AbortSignal.timeout(5000),
      });

      if (response.ok) {
        console.log("✅ Backend is awake and ready");
      }
    } catch (error) {
      console.log(
        "⚠️ Backend wake-up call failed (expected for cold starts):",
        error,
      );
    }
  };

  useEffect(() => {
    const keepBackendAlive = async () => {
      try {
        await fetch(API_ENDPOINTS.WAKE_UP, {
          signal: AbortSignal.timeout(3000),
        });
      } catch (error) {}
    };

    const interval = setInterval(keepBackendAlive, 5 * 60 * 1000);
    keepBackendAlive();

    return () => clearInterval(interval);
  }, []);

  const navigateToLevel = async (levelId: LevelId) => {
    if (!user) {
      router.push("/login");
      return;
    }

    try {
      const hasPurchased = progress.purchasedLevels?.[levelId];

      if (hasPurchased) {
        router.push({
          pathname: "/level-modules/[level]",
          params: { level: levelId },
        });
        return;
      }

      const response = await fetch(
        API_ENDPOINTS.CHECK_LEVEL_ACCESS_SPECIFIC(user.uid, levelId),
      );

      if (response.ok) {
        const { hasAccess: backendAccess } = await response.json();

        if (backendAccess) {
          // Actualizar estado local
          setProgress((prev) => ({
            ...prev,
            purchasedLevels: {
              ...prev.purchasedLevels,
              [levelId]: true,
            },
          }));

          router.push({
            pathname: "/level-modules/[level]",
            params: { level: levelId },
          });
          return;
        }
      }

      setSelectedLevel(levelId);
      setPaymentModalVisible(true);
    } catch (error) {
      console.error("Error checking level access:", error);
      setSelectedLevel(levelId);
      setPaymentModalVisible(true);
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
    router.replace("/");
  };

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" />
        <Text>Cargando tus datos...</Text>
        {user && (
          <View style={styles.userPreview}>
            <Text>Hola, {user.displayName || "Usuario"}!</Text>
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text
          style={[
            styles.abstractPattern,
            { top: -50, left: -20, transform: [{ rotate: "-15deg" }] },
          ]}
        >
          A
        </Text>
        <Text
          style={[
            styles.abstractPattern,
            { bottom: 100, right: -40, transform: [{ rotate: "25deg" }] },
          ]}
        >
          B
        </Text>
        <Text
          style={[
            styles.abstractPattern,
            { top: 200, right: 10, transform: [{ rotate: "5deg" }] },
          ]}
        >
          C
        </Text>
        {/* Sección del usuario */}
        <View style={styles.userSection}>
          {user ? (
            <>
              {/* Cabecera: avatar + nombre/email + acceso a Mi cuenta */}
              <View style={styles.profileHeader}>
                {user.photoURL ? (
                  <Image
                    source={{ uri: user.photoURL }}
                    style={styles.userAvatar}
                  />
                ) : (
                  <View style={[styles.userAvatar, styles.placeholderAvatar]}>
                    <Text style={styles.avatarText}>
                      {(user.displayName || user.email || "U")
                        .charAt(0)
                        .toUpperCase()}
                    </Text>
                  </View>
                )}

                <View style={styles.userInfo}>
                  <Text style={styles.userName} numberOfLines={1}>
                    {capitalizeName(user.displayName) || "Usuario"}
                  </Text>
                  <Text style={styles.userEmail} numberOfLines={1}>
                    {user.email}
                  </Text>
                  {!user.displayName && (
                    <TouchableOpacity onPress={() => router.push("/account")}>
                      <Text style={styles.addNameLink}>
                        ✏️ Agrega tu nombre
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>

                <TouchableOpacity
                  style={styles.settingsButton}
                  onPress={() => router.push("/account")}
                  accessibilityLabel="Mi cuenta"
                >
                  <Ionicons name="settings-outline" size={22} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              {/* Estadísticas en una fila */}
              <View style={styles.statsRow}>
                <View style={styles.statTile}>
                  <View style={styles.statValueRow}>
                    <FlameIcon size={18} color="#FF9500" />
                    <Text style={styles.statValue}>
                      {progress.stats?.daysStreak ?? 1}
                    </Text>
                  </View>
                  <Text style={styles.statLabel}>
                    {(progress.stats?.daysStreak ?? 1) === 1
                      ? "día de racha"
                      : "días de racha"}
                  </Text>
                </View>
                <View style={styles.statTile}>
                  <Text style={styles.statValue}>{studying}</Text>
                  <Text style={styles.statLabel}>Cursando</Text>
                </View>
                <View style={styles.statTile}>
                  <Text style={[styles.statValue, styles.statValueXp]}>
                    ⭐ {xp.total.toLocaleString("es")}
                  </Text>
                  <Text style={styles.statLabel}>XP</Text>
                </View>
              </View>

              {/* Redes sociales, lado a lado */}
              <View style={styles.socialRow}>
                <TouchableOpacity
                  style={[styles.socialPill, styles.instagramPill]}
                  onPress={() =>
                    Linking.openURL(
                      "https://www.instagram.com/bilingualsite01/",
                    )
                  }
                >
                  <InstagramIcon />
                  <Text style={[styles.socialPillText, styles.instagramText]}>
                    Instagram
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.socialPill, styles.facebookPill]}
                  onPress={() =>
                    Linking.openURL(
                      "https://web.facebook.com/tablerobil/?_rdc=1&_rdr#",
                    )
                  }
                >
                  <FacebookIcon />
                  <Text style={[styles.socialPillText, styles.facebookText]}>
                    Facebook
                  </Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <GuestSection />
          )}
        </View>

        {/* Sección de insignias */}
        {user &&
          progress.earnedBadges &&
          Object.keys(progress.earnedBadges).length > 0 && (
            <View style={styles.badgesSection}>
              <Text style={styles.sectionTitle}>Tus Insignias</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={styles.badgesContainer}>
                  {Object.entries(progress.earnedBadges).map(
                    ([unitId, badge]) => (
                      <View key={unitId} style={styles.badgeCard}>
                        <Image
                          source={{ uri: badge.insigniaUrl }}
                          style={styles.badgeImage}
                        />
                        <Text style={styles.badgeTitle}>{badge.unitTitle}</Text>
                      </View>
                    ),
                  )}
                </View>
              </ScrollView>
            </View>
          )}

        {/* Bienvenida: Billa y Billy flanquean el botón principal */}
        {user && (
          <View style={styles.welcomeCard}>
            <Character name="billaCorrect" height={118} />
            <View style={styles.welcomeCenter}>
              <Text style={styles.welcomeTitle}>
                ¡Hola,{" "}
                {capitalizeName(user.displayName)?.split(" ")[0] || "de nuevo"}!
              </Text>
              <Text style={styles.welcomeText}>¿Seguimos aprendiendo?</Text>
              <TouchableOpacity
                onPress={() => navigateToLevel(studying)}
                style={styles.welcomeButton}
              >
                <Text style={styles.buttonText}>
                  {xp.byLevel[studying].lessonsDone +
                    xp.byLevel[studying].readingsDone >
                  0
                    ? `Continuar ${studying}`
                    : `Iniciar Nivel ${studying}`}
                </Text>
              </TouchableOpacity>
            </View>
            <Character name="billyWelcome" height={108} />
          </View>
        )}

        <Text style={styles.sectionTitle}>Tu Progreso</Text>

        {/* Barra de progreso global */}
        <View style={styles.globalXpBar}>
          <Text style={styles.xpText}>
            ⭐ {xp.total.toLocaleString("es")} XP
          </Text>
          <Text style={styles.levelText}>
            Lección +{XP.lesson} · Lectura +{XP.reading} · Unidad completa +
            {XP.unitBonus} · Examen final +{XP.finalExam}
          </Text>
        </View>
        {availableLevels.map((level, i) => {
          if (level.comingSoon) {
            return (
              <View
                key={level.id}
                style={[styles.levelCard, styles.comingSoonCard]}
              >
                <View style={styles.levelHeader}>
                  <Text style={styles.levelTitle}>Nivel {level.name}</Text>
                  <Text style={styles.comingSoonBadge}>🔒 Próximamente</Text>
                </View>
                <Text style={styles.comingSoonText}>
                  Estamos preparando este nivel. ¡Muy pronto disponible!
                </Text>
                <View style={[styles.levelButton, styles.comingSoonButton]}>
                  <Text style={styles.comingSoonButtonText}>Próximamente</Text>
                </View>
              </View>
            );
          }

          const stats = xp.byLevel[level.id];
          const completedCount = stats.lessonsDone + stats.readingsDone;

          const hasAccess = progress.purchasedLevels?.[level.id];
          const freeLessonIds = hasAccess
            ? []
            : progress.freeLessons?.[level.id] || [];

          const progressPercentage = stats.progress * 100;

          // sugerir este nivel cuando el anterior (comprado) está casi terminado
          const previous = availableLevels[i - 1];
          const suggestNext =
            !hasAccess &&
            !!previous &&
            !!progress.purchasedLevels?.[previous.id] &&
            xp.byLevel[previous.id].progress >= NEXT_LEVEL_HINT_AT;

          return (
            <View key={level.id} style={styles.levelCard}>
              <View style={styles.levelHeader}>
                <Text style={styles.levelTitle}>Nivel {level.name}</Text>
                {hasAccess ? (
                  <Text style={styles.purchasedBadge}>✅ Comprado</Text>
                ) : (
                  <Text style={styles.locked}>🔒 Compra para desbloquear</Text>
                )}
              </View>

              {/* MANTENER las barras de progreso */}
              <View style={styles.progressContainer}>
                <Text style={styles.progressText}>
                  Completadas: {stats.lessonsDone}/{stats.lessonsTotal}{" "}
                  lecciones
                  {stats.readingsTotal > 0 &&
                    ` · ${stats.readingsDone}/${stats.readingsTotal} lecturas`}
                </Text>
                <View style={styles.progressBar}>
                  <View
                    style={[
                      styles.progressFill,
                      { width: `${progressPercentage}%` },
                    ]}
                  />
                </View>
                <Text style={styles.progressText}>
                  {Math.round(progressPercentage)}% completado
                </Text>

                {/* Mostrar XP ganado en este nivel */}
                {stats.xp > 0 && (
                  <Text style={styles.xpEarned}>
                    ⭐ {stats.xp.toLocaleString("es")} XP ganados
                  </Text>
                )}
              </View>

              {hasAccess ? (
                <TouchableOpacity
                  onPress={() => navigateToLevel(level.id)}
                  style={styles.levelButton}
                >
                  <Text style={styles.buttonText}>
                    {completedCount > 0 ? "Continuar" : "Comenzar"}
                  </Text>
                </TouchableOpacity>
              ) : (
                <>
                  {freeLessonIds.map((lessonId) => (
                    <TouchableOpacity
                      key={lessonId}
                      onPress={() => router.push(`/lesson/${lessonId}`)}
                      style={[styles.levelButton, styles.freeLessonButton]}
                    >
                      <Text style={styles.buttonText}>
                        {progress.completedLessons?.[lessonId]
                          ? "🎁 Repasar lección gratis"
                          : "🎁 Probar lección gratis"}
                      </Text>
                      {freeLessonTitles[lessonId] && (
                        <Text style={styles.freeLessonTitle}>
                          {freeLessonTitles[lessonId]}
                        </Text>
                      )}
                    </TouchableOpacity>
                  ))}
                  {suggestNext && (
                    <Text style={styles.nextLevelHint}>
                      🎉 ¡Ya casi terminás {previous.id}! Seguí con {level.id}.
                    </Text>
                  )}
                  {selectedLevel !== level.id && (
                    <TouchableOpacity
                      onPress={() => handleBuyLevel(level.id)}
                      style={[styles.levelButton, styles.buyButton]}
                    >
                      <Text style={styles.buttonText}>
                        🔓 Desbloquear nivel {level.id}
                      </Text>
                    </TouchableOpacity>
                  )}
                </>
              )}

              {/* Modal de pago */}
              {selectedLevel === level.id && (
                <PurchaseLevel
                  levelId={selectedLevel}
                  lessonsTotal={stats.lessonsTotal}
                  readingsTotal={stats.readingsTotal}
                  onClose={() => setSelectedLevel(null)}
                  onFreeLessons={(granted) =>
                    setProgress((prev) => {
                      const merged = { ...(prev.freeLessons || {}) };
                      Object.entries(granted).forEach(([lvl, ids]) => {
                        merged[lvl] = Array.from(
                          new Set([...(merged[lvl] || []), ...ids]),
                        );
                      });
                      return { ...prev, freeLessons: merged };
                    })
                  }
                  onPurchased={(purchasedId) =>
                    setProgress((prev) => ({
                      ...prev,
                      purchasedLevels: {
                        ...prev.purchasedLevels,
                        [purchasedId]: true,
                      },
                    }))
                  }
                />
              )}
            </View>
          );
        })}

        {user && (
          <View style={styles.levelCard}>
            <Text style={styles.levelTitle}>💬 ¿Qué te parece la app?</Text>
            <Text style={styles.feedbackText}>
              Tu opinión nos ayuda a decidir qué mejorar y qué contenido
              agregar.
            </Text>
            <TouchableOpacity
              onPress={() => router.push("/feedback")}
              style={styles.levelButton}
            >
              <Text style={styles.buttonText}>Dejar mi opinión</Text>
            </TouchableOpacity>
          </View>
        )}

        {/*      {user && (
          <TouchableOpacity
            onPress={() => router.push("/account")}
            style={styles.logoutButton}
          >
            <Text style={styles.logoutText}>Mi cuenta</Text>
          </TouchableOpacity>
        )} */}

        {user && (
          <TouchableOpacity onPress={handleLogout} style={styles.logoutButton}>
            <Text style={styles.logoutText}>Cerrar sesión</Text>
          </TouchableOpacity>
        )}
        <View style={styles.footer}>
          <Text style={styles.footerText}>Síguenos en redes sociales</Text>
          <View style={styles.socialIcons}>
            <TouchableOpacity
              onPress={() =>
                Linking.openURL("https://www.instagram.com/bilingualsite01/")
              }
              style={styles.socialButton}
            >
              <InstagramIcon />
              <Text style={styles.instagramSocialText}>Instagram</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() =>
                Linking.openURL(
                  "https://web.facebook.com/tablerobil/?_rdc=1&_rdr#",
                )
              }
              style={styles.facebookSocialButton}
            >
              <FacebookIcon />
              <Text style={styles.facebookSocialText}>Facebook</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.copyright}>
            © {new Date().getFullYear()} Bilingual Site
          </Text>
          <Text
            style={styles.privacyLink}
            onPress={() => router.push("/privacy")}
          >
            Política de privacidad
          </Text>
        </View>
      </ScrollView>
      <Toast config={toastConfig} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: "#9365FF",
    padding: 20,
    paddingBottom: 60,
    position: "relative",
    overflow: "hidden",
  },
  abstractPattern: {
    position: "absolute",
    fontSize: 250,
    fontWeight: "bold",
    color: "rgba(255, 255, 255, 0.08)",
    zIndex: -1,
  },
  userHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 20,
  },
  userSection: {
    marginBottom: 20,
    padding: 16,
    backgroundColor: "rgba(255, 255, 255, 0.1)",
    borderRadius: 15,
  },
  userAvatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 3,
    borderColor: "#FFFFFF",
    backgroundColor: "#EDE9FE",
  },
  placeholderAvatar: {
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#D82989",
  },
  avatarText: {
    color: "#FFFFFF",
    fontSize: 24,
    fontWeight: "bold",
    fontFamily: "Poppins", // Tipografía destacada
  },
  userInfo: {
    flex: 1,
    marginLeft: 14,
    minWidth: 0,
  },
  profileHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  settingsButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 255, 255, 0.18)",
    marginLeft: 8,
  },
  addNameLink: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "600",
    textDecorationLine: "underline",
    fontFamily: "Poppins",
  },
  statsRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 16,
  },
  statTile: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: 12,
    backgroundColor: "rgba(255, 255, 255, 0.16)",
  },
  statValueRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  statValue: {
    fontSize: 18,
    fontWeight: "bold",
    color: "#FFFFFF",
    fontFamily: "Poppins",
  },
  statValueXp: { color: "#FFD700" },
  statLabel: {
    fontSize: 12,
    color: "#F3EEFF",
    marginTop: 2,
    textAlign: "center",
    fontFamily: "Poppins",
  },
  socialRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 12,
  },
  socialPill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: "#FFFFFF",
    borderWidth: 2,
  },
  instagramPill: { borderColor: "#E1306C" },
  facebookPill: { borderColor: "#1877F2" },
  socialPillText: { fontSize: 14 },
  userName: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#FFFFFF",
    marginBottom: 2,
    fontFamily: "Poppins",
  },
  userEmail: {
    fontSize: 13,
    color: "#E0E0E0",
    marginBottom: 2,
    fontFamily: "Poppins",
  },
  badgesSection: {
    marginBottom: 20,
  },
  badgesContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    marginTop: 10,
  },
  badgeCard: {
    width: 80,
    alignItems: "center",
    margin: 8,
    padding: 10,
    backgroundColor: "rgba(255, 255, 255, 0.15)",
    borderRadius: 10,
    // Sombra sutil para "flotar" ligeramente sobre el fondo
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 3, // Para Android
  },
  badgeImage: {
    width: 50,
    height: 50,
    resizeMode: "contain",
    marginBottom: 5,
  },
  badgeTitle: {
    fontSize: 12,
    color: "#FFFFFF",
    textAlign: "center",
    fontFamily: "Poppins",
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: "#4C1D95", // Magenta vibrante
    marginBottom: 10,
    fontFamily: "Poppins",
  },

  title: {
    fontSize: 20,
    fontWeight: "700",
    color: "#4C1D95",
    fontFamily: "Poppins",
  },
  email: {
    fontSize: 14,
    color: "#ffffff",
    fontFamily: "Poppins",
  },

  globalXpBar: {
    alignItems: "center",
    marginBottom: 30,
    // Fondo más limpio
    backgroundColor: "#FFFFFF",
    padding: 15,
    borderRadius: 12,
    // Sombra sutil para que flote
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 5,
  },
  xpText: {
    fontSize: 16,
    fontWeight: "600",
    marginBottom: 8,
    color: "#1E1B4B",
    fontFamily: "Poppins",
  },
  levelText: {
    marginTop: 8,
    fontSize: 14,
    color: "#6B7280",
    fontFamily: "Poppins",
  },

  /* MEJORA EN TARJETAS DE NIVELES */
  levelCard: {
    backgroundColor: "#FFFFFF", // Fondo blanco más limpio
    borderRadius: 16, // Bordes más redondeados
    padding: 18, // Ligeramente más padding
    marginBottom: 20,
    // Sombra más pronunciada y profesional
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 }, // Desplazamiento vertical para efecto "elevado"
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 8,
  },
  levelHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 10,
  },
  levelTitle: {
    fontSize: 18, // Ligeramente más grande
    fontWeight: "700",
    color: "#4C1D95",
    fontFamily: "Poppins",
  },
  locked: {
    color: "#C26A00",
    fontSize: 12,
    fontWeight: "600",
    fontFamily: "Poppins",
    backgroundColor: "#FFF3E0",
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 20,
    overflow: "hidden",
  },
  progressText: {
    fontFamily: "Poppins",
    fontSize: 13,
    color: "#444",
  },
  progressContainer: {
    marginBottom: 10,
  },
  progressBar: {
    /*  backgroundColor: "#DDD6FE", */
    height: 10,
    borderRadius: 5,
    overflow: "hidden",
    marginVertical: 6,

    backgroundColor: "#E0E0E0",
  },
  progressFill: {
    height: 10,
    backgroundColor: "#4CAF50",
  },
  welcomeCard: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    backgroundColor: "#FFFFFF",
    borderRadius: 18,
    paddingHorizontal: 8,
    paddingTop: 12,
    marginBottom: 16,
    overflow: "hidden",
  },
  welcomeCenter: {
    flex: 1,
    alignItems: "center",
    paddingBottom: 14,
    paddingHorizontal: 4,
  },
  welcomeTitle: {
    fontSize: 17,
    fontWeight: "800",
    color: "#4C1D95",
    textAlign: "center",
  },
  welcomeText: {
    fontSize: 13,
    color: "#666",
    textAlign: "center",
    marginTop: 2,
  },
  welcomeButton: {
    backgroundColor: "#D82989",
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: "center",
    marginTop: 10,
    alignSelf: "stretch",
  },
  levelButton: {
    backgroundColor: "#D82989",
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: "center",
    marginTop: 15,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 3,
    elevation: 4,
  },
  disabledButton: {
    backgroundColor: "#D1D5DB",
  },
  buttonText: {
    color: "#FFFFFF",
    fontWeight: "600",
    fontSize: 15,
    fontFamily: "Poppins",
  },
  instagramText: {
    marginLeft: 10,
    color: "#E1306C",
    fontWeight: "700",
    fontSize: 14,
    fontFamily: "Poppins",
  },
  facebookText: {
    marginLeft: 10,
    color: "#1877F2",
    fontWeight: "700",
    fontSize: 14,
    fontFamily: "Poppins",
  },
  footer: {
    marginTop: 10,
    padding: 16,
    alignItems: "center",
  },
  footerText: {
    fontSize: 16,
    fontWeight: "500",
    marginBottom: 12,
    color: "#eeeeeeff",
  },
  socialIcons: {
    flexDirection: "row",
    justifyContent: "center",
    marginBottom: 12,
  },
  socialButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 12,
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: "white",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 5,
    borderWidth: 2,
    borderColor: "#E1306C",
    minWidth: 140,
  },
  facebookSocialButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: 12,
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: "white",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 5,
    borderWidth: 2,
    borderColor: "#1877F2",
    minWidth: 140,
  },
  socialText: {
    marginLeft: 10,
    color: "#D82989",
    fontWeight: "700",
    fontSize: 14,
    fontFamily: "Poppins",
  },
  instagramSocialText: {
    marginLeft: 10,
    color: "#E1306C",
    fontWeight: "700",
    fontSize: 14,
    fontFamily: "Poppins",
  },
  facebookSocialText: {
    marginLeft: 10,
    color: "#1877F2",
    fontWeight: "700",
    fontSize: 14,
    fontFamily: "Poppins",
  },
  copyright: {
    fontSize: 12,
    color: "#eeeeeeff",
  },
  privacyLink: {
    marginTop: 6,
    fontSize: 12,
    color: "#FFFFFF",
    textDecorationLine: "underline",
  },
  subscribeButton: {
    backgroundColor: "#6C63FF",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
    borderRadius: 8,
    marginVertical: 10,
  },
  subscribeButtonText: {
    color: "white",
    marginLeft: 8,
    fontWeight: "bold",
  },

  modalContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  modalContent: {
    backgroundColor: "white",
    padding: 20,
    borderRadius: 10,
    width: "80%",
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 10,
    textAlign: "center",
  },
  modalText: {
    fontSize: 16,
    marginBottom: 20,
    textAlign: "center",
  },
  modalButtons: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  cancelButton: {
    padding: 10,
    borderRadius: 5,
    backgroundColor: "#e0e0e0",
    flex: 1,
    marginRight: 10,
    alignItems: "center",
  },
  cancelButtonText: {
    color: "#333",
  },
  payButton: {
    padding: 10,
    borderRadius: 5,
    backgroundColor: "#4CAF50",
    flex: 1,
    alignItems: "center",
  },
  payButtonText: {
    color: "white",
    fontWeight: "bold",
  },
  lockedButton: {
    backgroundColor: "#6c757d",
  },
  freeLessonTitle: {
    color: "#FFFFFF",
    fontSize: 13,
    marginTop: 2,
    opacity: 0.9,
  },
  freeLessonButton: {
    backgroundColor: "#4CAF50",
    marginBottom: 8,
  },
  purchasedBadge: {
    color: "#2E7D32",
    fontWeight: "600",
    fontSize: 12,
    fontFamily: "Poppins",
    backgroundColor: "#E8F5E9",
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 20,
    overflow: "hidden",
  },
  buyButton: {
    backgroundColor: "#FF9500", // Color naranja para comprar
  },
  logoutButton: {
    alignSelf: "center",
    marginTop: 8,
    paddingVertical: 12,
    paddingHorizontal: 32,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "rgba(255, 255, 255, 0.7)",
    backgroundColor: "rgba(255, 255, 255, 0.12)",
  },
  logoutText: {
    color: "#FFFFFF",
    fontWeight: "600",
    fontSize: 15,
    fontFamily: "Poppins",
  },
  feedbackText: {
    color: "#666",
    marginTop: 6,
    fontFamily: "Poppins",
  },
  comingSoonCard: {
    opacity: 0.85,
  },
  comingSoonBadge: {
    color: "#777",
    fontWeight: "600",
    fontSize: 12,
    fontFamily: "Poppins",
    backgroundColor: "#EEEEEE",
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 20,
    overflow: "hidden",
  },
  comingSoonText: {
    color: "#666",
    fontFamily: "Poppins",
  },
  comingSoonButton: {
    backgroundColor: "#BDBDBD",
    shadowOpacity: 0,
    elevation: 0,
  },
  comingSoonButtonText: {
    color: "#FFFFFF",
    fontWeight: "600",
    fontSize: 15,
    fontFamily: "Poppins",
  },
  nextLevelHint: {
    color: "#D82989",
    fontWeight: "600",
    fontFamily: "Poppins",
    textAlign: "center",
    marginBottom: 8,
  },
  xpEarned: {
    color: "#666",
    fontSize: 12,
    marginTop: 4,
    fontFamily: "Poppins",
  },

  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "#f8f9fa",
    padding: 20,
  },
  loadingText: {
    fontSize: 18,
    fontWeight: "600",
    color: "#2c3e50",
    marginTop: 20,
    fontFamily: "System", // o la fuente que uses en tu app
    textAlign: "center",
  },
  userPreview: {
    marginTop: 30,
    padding: 20,
    backgroundColor: "white",
    borderRadius: 12,
    alignItems: "center",
    shadowColor: "#000",
    shadowOffset: {
      width: 0,
      height: 2,
    },
    shadowOpacity: 0.1,
    shadowRadius: 3.84,
    elevation: 5,
    borderWidth: 1,
    borderColor: "#e9ecef",
  },
  userPreviewText: {
    fontSize: 16,
    fontWeight: "500",
    color: "#495057",
    fontFamily: "System",
  },
  loaderAnimation: {
    marginBottom: 20,
  },
});
