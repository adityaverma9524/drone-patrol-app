// app/LaunchScreen.js
import React, { useEffect, useRef, useState } from "react";

import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Platform,
  Alert,
  Animated,
  ActivityIndicator,
  Image,
  DeviceEventEmitter, // added for local event emit
} from "react-native";
import MapView, { Marker, Circle } from "react-native-maps";
import * as Location from "expo-location";
import axios from "axios";
import { LinearGradient } from "expo-linear-gradient";

const BACKEND = "http://172.16.38.9:3000"; // backend IP

// helpers
function metersToLatLonOffsets(radiusM, centerLat) {
  const dLat = radiusM / 111111.0;
  const dLonFactor = 111111.0 * Math.cos((centerLat * Math.PI) / 180.0);
  const dLon = radiusM / dLonFactor;
  return { dLat, dLon };
}
function computeCirclePoints(center, radiusM, numPoints = 120) {
  const pts = [];
  const { dLat, dLon } = metersToLatLonOffsets(radiusM, center.latitude);
  for (let i = 0; i < numPoints; i++) {
    const ang = (2 * Math.PI * i) / numPoints;
    pts.push({
      latitude: center.latitude + dLat * Math.cos(ang),
      longitude: center.longitude + dLon * Math.sin(ang),
    });
  }
  return pts;
}
function lerpCoord(a, b, t) {
  return {
    latitude: a.latitude + (b.latitude - a.latitude) * t,
    longitude: a.longitude + (b.longitude - a.longitude) * t,
  };
}

export default function LaunchScreen() {
  // inputs
  const [radius, setRadius] = useState("");
  const [duration, setDuration] = useState("");

  const [userLoc, setUserLoc] = useState(null);     // for map focus
  const [centerLoc, setCenterLoc] = useState(null); // pinned circle center

  const [isLaunching, setIsLaunching] = useState(false);
  const [launchCountdown, setLaunchCountdown] = useState(3); // show 3..2..1
  const [launched, setLaunched] = useState(false);
  const [timeLeft, setTimeLeft] = useState(null);
  const [missionId, setMissionId] = useState(null);

  // new: returning state to avoid double presses
  const [isReturning, setIsReturning] = useState(false);

  // drone
  const [dronePos, setDronePos] = useState(null);
  const circlePointsRef = useRef([]);
  const orbitIntervalRef = useRef(null);
  const orbitIndexRef = useRef(0);

  const countdownRef = useRef(null);
  const panelY = useRef(new Animated.Value(0)).current;

  // in-app keypad state
  const [activeInput, setActiveInput] = useState(null); // "radius" | "duration" | null
  const keypadY = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(panelY, { toValue: 1, duration: 350, useNativeDriver: true }).start();
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== "granted") return;
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        setUserLoc(loc);
        setCenterLoc(loc); // use user location initially as pin
        setDronePos(loc);  // drone starts at pin
      } catch {}
    })();
    return () => {
      clearOrbit();
      if (countdownRef.current) clearInterval(countdownRef.current);
    };
  }, []);

  useEffect(() => {
    if (!launched) return;
    countdownRef.current = setInterval(() => {
      setTimeLeft(prev => {
        if (!prev || prev <= 1) {
          clearInterval(countdownRef.current);
          handleCompleteMission();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(countdownRef.current);
  }, [launched]);

  // animate keypad in/out
  useEffect(() => {
    if (activeInput) {
      Animated.timing(keypadY, { toValue: 1, duration: 250, useNativeDriver: true }).start();
    } else {
      Animated.timing(keypadY, { toValue: 0, duration: 200, useNativeDriver: true }).start();
    }
  }, [activeInput]);

  const refreshLocation = async () => {
    try {
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
      const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
      setUserLoc(loc);
      return true;
    } catch {
      Alert.alert("Location error", "Could not get location.");
      return false;
    }
  };

  // orbit around centerLoc
  const startOrbit = (center, radiusMeters) => {
    clearOrbit();
    const pts = computeCirclePoints(center, radiusMeters, 180);
    circlePointsRef.current = pts;
    orbitIndexRef.current = 0;
    setDronePos(pts[0]); // start on circumference
    const periodSec = 30;
    const tickMs = Math.floor((periodSec * 1000) / pts.length);
    orbitIntervalRef.current = setInterval(() => {
      orbitIndexRef.current = (orbitIndexRef.current + 1) % pts.length;
      setDronePos(circlePointsRef.current[orbitIndexRef.current]);
    }, tickMs);
  };
  const clearOrbit = () => {
    if (orbitIntervalRef.current) {
      clearInterval(orbitIntervalRef.current);
      orbitIntervalRef.current = null;
    }
  };
  const returnDroneVisualToCenter = async (center) => {
    clearOrbit();
    if (!dronePos) {
      setDronePos(center);
      return;
    }
    const from = dronePos;
    const steps = 20;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      setDronePos(lerpCoord(from, center, t));
      // eslint-disable-next-line no-await-in-loop
      await new Promise(res => setTimeout(res, 25));
    }
    setDronePos(center);
  };

  // LAUNCH: 3s countdown then start visual orbit locally
  const startLaunch = async () => {
    if (!radius || !duration) {
      Alert.alert("Please enter radius and duration.");
      return;
    }

    // close keypad if open
    setActiveInput(null);

    // show launching spinner & countdown
    setLaunchCountdown(3);
    setIsLaunching(true);

    // get fresh location first
    const ok = await refreshLocation();
    if (!ok || !centerLoc) { setIsLaunching(false); return; }

    // 3-second visual countdown
    let cnt = 3;
    const interval = setInterval(() => {
      cnt -= 1;
      setLaunchCountdown(cnt);
      if (cnt <= 0) {
        clearInterval(interval);

        // start local visual mission: start orbit and UI change
        setLaunched(true);
        // set timeLeft according to duration (minutes -> seconds)
        const dur = parseFloat(duration) || 0;
        setTimeLeft(Math.max(0, Math.floor(dur * 60)));
        // start visual orbit
        startOrbit(centerLoc, parseFloat(radius) || 60);

        // stop "launching" spinner
        setIsLaunching(false);
        setLaunchCountdown(3);

        // optional backend call: uncomment if you want to register mission on backend
        /*
        axios.post(`${BACKEND}/launch`, {
          lat: centerLoc.latitude,
          lng: centerLoc.longitude,
          radius: parseFloat(radius),
          duration: parseFloat(duration),
        }).then(res => {
          const mission = res.data.mission;
          setMissionId(mission.id);
        }).catch(()=>{/* ignore backend errors *\/});
        */
      }
    }, 1000);
  };

  // complete - emits missionReturned locally and then clears state
  const handleCompleteMission = async () => {
    // preserve current values to build the emitted mission object
    const curMissionId = missionId;
    const curCenter = centerLoc ? { ...centerLoc } : null;
    const curRadius = parseFloat(radius) || 0;
    const curDuration = parseFloat(duration) || 0;
    const curTimeLeft = timeLeft; // seconds or null

    if (curMissionId) {
      try { await axios.post(`${BACKEND}/complete`, { id: curMissionId }); } catch {}
    }
    if (curCenter) await returnDroneVisualToCenter(curCenter);

    // Build a best-effort mission object to send to history tab
    try {
      const totalSeconds = Math.max(0, Math.floor(curDuration * 60));
      // If timeLeft is available, compute elapsed; otherwise assume full duration
      const elapsedSeconds = (typeof curTimeLeft === "number") ? (totalSeconds - curTimeLeft) : totalSeconds;
      const actualDurationMin = Math.max(0, Math.round(elapsedSeconds / 60));

      const nowIso = new Date().toISOString();
      const missionObj = {
        id: curMissionId || `local-${Date.now()}`,
        lat: curCenter?.latitude ?? null,
        lng: curCenter?.longitude ?? null,
        endLat: curCenter?.latitude ?? null,
        endLng: curCenter?.longitude ?? null,
        radius: curRadius,
        duration: curDuration,
        actualDurationMin,
        // timestamps: prefer endTime for completed missions
        startTime: nowIso,
        endTime: nowIso,
        time: nowIso,
      };

      // Emit local event so history screen updates immediately
      DeviceEventEmitter.emit("missionReturned", missionObj);
    } catch (e) {
      // non-critical
      console.warn("emit missionReturned failed", e);
    }

    // restore UI / local state as before
    setLaunched(false);
    setTimeLeft(null);
    setMissionId(null);
    setRadius("");
    setDuration("");
  };

  const returnDrone = async () => {
    if (isReturning) return; // prevent double press
    setIsReturning(true);

    // fire-and-forget backend call so UI doesn't hang if backend is slow/offline
    axios.post(`${BACKEND}/return`, { reason: "manual" })
      .catch((e) => {
        console.warn("Return API call failed (non-blocking):", e.message || e);
      });

    // perform local completion flow (visual return + history emit)
    try {
      await handleCompleteMission();
    } finally {
      setIsReturning(false);
    }
  };

  const formatTime = s => s == null ? "--:--" : `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;

  // Keypad helpers
  const appendKey = (digit) => {
    if (!activeInput) return;
    const setter = activeInput === "radius" ? setRadius : setDuration;
    const current = activeInput === "radius" ? radius : duration;
    if (digit === ".") {
      if (current.includes(".")) return;
      if (current === "") {
        setter("0.");
        return;
      }
    }
    setter(current + digit);
  };
  const backspaceKey = () => {
    if (!activeInput) return;
    const setter = activeInput === "radius" ? setRadius : setDuration;
    const current = activeInput === "radius" ? radius : duration;
    setter(current.slice(0, -1));
  };
  const clearKey = () => {
    if (!activeInput) return;
    const setter = activeInput === "radius" ? setRadius : setDuration;
    setter("");
  };
  const doneKey = () => {
    setActiveInput(null);
  };

  const keypadTranslateY = keypadY.interpolate({
    inputRange: [0, 1],
    outputRange: [250, 0],
  });

  return (
    <View style={{ flex: 1 }}>
      <MapView style={{ flex: 1 }}
        initialRegion={{
          latitude: userLoc ? userLoc.latitude : 30.35,
          longitude: userLoc ? userLoc.longitude : 76.37,
          latitudeDelta: 0.01, longitudeDelta: 0.01,
        }}
        showsUserLocation>
        {centerLoc && (
          <>
            {/* PIN at circle center */}
            <Marker coordinate={centerLoc} pinColor="blue" />
            <Circle center={centerLoc} radius={parseFloat(radius) || 60}
              fillColor={launched ? "rgba(0,0,255,0.12)" : "rgba(0,0,255,0.18)"}
              strokeColor={launched ? "rgba(200,0,0,0.9)" : "rgba(0,0,255,0.8)"}
              strokeWidth={3}/>
          </>
        )}
        {dronePos && (
          <Marker coordinate={dronePos} anchor={{ x:0.5,y:0.5 }}>
            <Image source={require("../assets/images/drone.png")} style={{ width:34, height:34 }} />
          </Marker>
        )}
      </MapView>

      <Animated.View style={[styles.bottomPanel, { opacity: panelY }]}>
        {isLaunching ? (
          // Launching view: shows ActivityIndicator and countdown text (3..2..1)
          <View style={styles.cardRow}>
            <ActivityIndicator size="large" color="#fff" style={{ marginRight:12 }} />
            <Text style={{ color:"#fff", fontWeight:"700" }}>
              {launchCountdown > 0 ? `Launching in ${launchCountdown}...` : "Launching..."}
            </Text>
          </View>
        ) : !launched ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Launch Drone</Text>

            <TouchableOpacity activeOpacity={0.8} onPress={() => setActiveInput("radius")}>
              <View pointerEvents="none">
                <TextInput
                  value={radius}
                  editable={false}
                  style={styles.input}
                  placeholder="Radius (meters)"
                  placeholderTextColor="#999"
                />
              </View>
            </TouchableOpacity>

            <TouchableOpacity activeOpacity={0.8} onPress={() => setActiveInput("duration")} style={{marginTop:10}}>
              <View pointerEvents="none">
                <TextInput
                  value={duration}
                  editable={false}
                  style={[styles.input,{marginTop:0}]}
                  placeholder="Duration (minutes)"
                  placeholderTextColor="#999"
                />
              </View>
            </TouchableOpacity>

            <TouchableOpacity onPress={startLaunch} style={{marginTop:12}}>
              <LinearGradient colors={["#1177ff","#0b6bff"]} style={styles.launchButton}>
                <Text style={styles.launchText}>Launch Drone</Text>
              </LinearGradient>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.returnBar}>
            <Text style={styles.timeText}>Time Left: {formatTime(timeLeft)}</Text>

            <TouchableOpacity
              onPress={returnDrone}
              style={[styles.returnButton, isReturning ? { opacity: 0.7 } : {}]}
              disabled={isReturning}
            >
              {isReturning ? (
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <ActivityIndicator size="small" color="#fff" style={{ marginRight: 8 }} />
                  <Text style={styles.returnText}>Returning...</Text>
                </View>
              ) : (
                <Text style={styles.returnText}>Return Drone</Text>
              )}
            </TouchableOpacity>
          </View>
        )}
      </Animated.View>

      {/* In-app numeric keypad */}
      <Animated.View style={[
        styles.keypadContainer,
        { transform: [{ translateY: keypadTranslateY }], opacity: activeInput ? 1 : 0.0 }
      ]} pointerEvents={activeInput ? "auto" : "none"}>
        <View style={styles.keypadRow}>
          {["1","2","3"].map(k => (
            <TouchableOpacity key={k} style={styles.key} onPress={() => appendKey(k)}>
              <Text style={styles.keyText}>{k}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.keypadRow}>
          {["4","5","6"].map(k => (
            <TouchableOpacity key={k} style={styles.key} onPress={() => appendKey(k)}>
              <Text style={styles.keyText}>{k}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.keypadRow}>
          {["7","8","9"].map(k => (
            <TouchableOpacity key={k} style={styles.key} onPress={() => appendKey(k)}>
              <Text style={styles.keyText}>{k}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.keypadRow}>
          <TouchableOpacity style={styles.key} onPress={() => appendKey(".")}>
            <Text style={styles.keyText}>.</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.key} onPress={() => appendKey("0")}>
            <Text style={styles.keyText}>0</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.key} onPress={backspaceKey}>
            <Text style={styles.keyText}>⌫</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.keypadBottomRow}>
          <TouchableOpacity style={styles.keyOpt} onPress={clearKey}>
            <Text style={styles.keyOptText}>Clear</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.keyOptPrimary} onPress={doneKey}>
            <Text style={styles.keyOptPrimaryText}>Done</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>

    </View>
  );
}

const styles = StyleSheet.create({
  bottomPanel:{ position:"absolute", left:12, right:12, bottom:18 },
  card:{ backgroundColor:"rgba(0,0,0,0.6)", padding:14, borderRadius:12 },
  cardTitle:{ color:"#7fffb0", fontWeight:"700", fontSize:16, textAlign:"center", marginBottom:8 },
  input:{ backgroundColor:"#fff", borderRadius:8, paddingHorizontal:12, paddingVertical:10, fontSize:16, marginTop:8, color:"#000" },
  launchButton:{ paddingVertical:14, borderRadius:10, alignItems:"center" },
  launchText:{ color:"white", fontWeight:"700", fontSize:16 },
  returnBar:{ backgroundColor:"rgba(0,0,0,0.7)", padding:10, borderRadius:12, flexDirection:"row", justifyContent:"space-between" },
  timeText:{ color:"white", fontWeight:"700", fontSize:14 },
  returnButton:{ backgroundColor:"#b32020", paddingHorizontal:16, paddingVertical:10, borderRadius:8 },
  returnText:{ color:"white", fontWeight:"700" },
  cardRow:{ backgroundColor:"rgba(0,0,0,0.6)", padding:14, borderRadius:12, flexDirection:"row", alignItems:"center", justifyContent:"center" },

  // keypad styles
  keypadContainer: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 18,
    backgroundColor: "#0b0b0b",
    borderRadius: 12,
    padding: 10,
    elevation: 10,
  },
  keypadRow: { flexDirection: "row", justifyContent: "space-between", marginBottom: 8 },
  key: {
    flex: 1,
    marginHorizontal: 6,
    backgroundColor: "#1e1e1e",
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  keyText: { color: "#fff", fontSize: 20, fontWeight: "700" },
  keypadBottomRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 },
  keyOpt: {
    flex: 1,
    marginRight: 6,
    backgroundColor: "#2b2b2b",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  keyOptPrimary: {
    flex: 1,
    marginLeft: 6,
    backgroundColor: "#1177ff",
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  keyOptText: { color: "#fff", fontWeight: "700" },
  keyOptPrimaryText: { color: "#fff", fontWeight: "700" },
});