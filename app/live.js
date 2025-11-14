// app/live.js
import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Image, Platform } from "react-native";
import MapView, { Marker, Circle } from "react-native-maps";
import axios from "axios";
import { io } from "socket.io-client";
import { DeviceEventEmitter } from "react-native";

const BACKEND = "http://172.16.38.9:3000";

/** Helpers copied / adapted from LaunchScreen */
function metersToLatLonOffsets(radiusM, centerLat) {
  const dLat = radiusM / 111111.0;
  const dLonFactor = 111111.0 * Math.cos((centerLat * Math.PI) / 180.0);
  const dLon = radiusM / dLonFactor;
  return { dLat, dLon };
}
function computeCirclePoints(center, radiusM, numPoints = 180) {
  if (!center) return [];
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

export default function ExploreScreen() {
  const [activeMission, setActiveMission] = useState(null); // latest active mission object
  const socketRef = useRef(null);

  // visual orbit state
  const [dronePos, setDronePos] = useState(null);
  const circlePointsRef = useRef([]);
  const orbitIdxRef = useRef(0);
  const orbitIntervalRef = useRef(null);

  // Map camera region
  const [region, setRegion] = useState(null);

  useEffect(() => {
    // fetch latest mission from /history (the backend returns sorted list)
    const fetchLatest = async () => {
      try {
        const res = await axios.get(`${BACKEND}/history`);
        if (res.data && res.data.length > 0) {
          const latest = res.data[0];
          setActiveMission(latest);
          setRegion({ latitude: latest.lat, longitude: latest.lng });
          startOrbitForMission(latest);
        } else {
          setActiveMission(null);
          stopOrbit();
        }
      } catch (e) {
        console.warn("fetchLatest error", e);
      }
    };

    fetchLatest();

    // socket: update live view when backend emits launch/complete
    socketRef.current = io(BACKEND, { transports: ["websocket"] });

    socketRef.current.on("connect_error", (err) => {
      // silent catch
      // console.warn("socket connect_error", err);
    });

    socketRef.current.on("launch", (mission) => {
      // mission started
      setActiveMission(mission);
      setRegion({ latitude: mission.lat, longitude: mission.lng });
      startOrbitForMission(mission);
    });

    socketRef.current.on("complete", (mission) => {
      // mission completed -> we still show it as last patrol but stop orbit (or you may keep showing)
      setActiveMission(mission);
      setRegion({ latitude: mission.lat, longitude: mission.lng });
      // stop orbit after completion since patrol ended
      stopOrbit();
      // keep final drone position at center
      setDronePos({ latitude: mission.endLat ?? mission.lat, longitude: mission.endLng ?? mission.lng });
    });

    // local immediate updates when user returns drone
    const localListener = (mission) => {
      setActiveMission(mission);
      setRegion({ latitude: mission.lat, longitude: mission.lng });
      // stop orbit as mission returned
      stopOrbit();
      setDronePos({ latitude: mission.endLat ?? mission.lat, longitude: mission.endLng ?? mission.lng });
    };
    DeviceEventEmitter.addListener("missionReturned", localListener);

    return () => {
      if (socketRef.current) socketRef.current.disconnect();
      DeviceEventEmitter.removeListener("missionReturned", localListener);
      stopOrbit();
    };
  }, []);

  // Orbit helpers
  const startOrbitForMission = (mission) => {
    stopOrbit();
    if (!mission || !mission.lat || !mission.lng) return;
    const center = { latitude: mission.lat, longitude: mission.lng };
    const radiusMeters = parseFloat(mission.radius) || 60;
    const pts = computeCirclePoints(center, radiusMeters, 180);
    circlePointsRef.current = pts;
    orbitIdxRef.current = 0;
    if (pts.length > 0) setDronePos(pts[0]);

    // orbit period (seconds) — you can change speed here
    const periodSec = 30;
    const tickMs = Math.floor((periodSec * 1000) / pts.length);
    orbitIntervalRef.current = setInterval(() => {
      orbitIdxRef.current = (orbitIdxRef.current + 1) % circlePointsRef.current.length;
      setDronePos(circlePointsRef.current[orbitIdxRef.current]);
    }, tickMs);
  };

  const stopOrbit = () => {
    if (orbitIntervalRef.current) {
      clearInterval(orbitIntervalRef.current);
      orbitIntervalRef.current = null;
    }
  };

  // live feed: if mission.liveFeedUrl provided, prefer it (HLS/MJPEG etc).
  // For HLS you'd typically use a native video player. For simplicity, if it's an image or MJPEG URL it will display.
  const renderFeed = () => {
    const url = activeMission?.liveFeedUrl;
    if (url) {
      // If it's an HLS stream you may want to use expo-av or a WebView; keep simple: show Image if it is an MJPEG/info URL
      // If you have an HLS stream, replace this <Image> with Video (expo-av) and set source={{ uri: url }}
      return (
        <Image
          source={{ uri: url }}
          style={styles.feed}
          resizeMode="cover"
          onError={() => {/* fail silently - fallback below */}}
        />
      );
    }

    // fallback placeholder image (static)
    return (
      <Image
        source={{ uri: "https://i.ibb.co/Y2kRz5S/sample-crowd.jpg" }}
        style={styles.feed}
        resizeMode="cover"
      />
    );
  };

  return (
    <View style={styles.container}>
      <Text style={styles.header}>🔴 Live Surveillance</Text>

      {/* Live feed */}
      <View style={styles.feedContainer}>
        {renderFeed()}
        <Text style={styles.feedCaption}>
          {activeMission ? "Live feed (mission active)" : "No active mission — placeholder feed"}
        </Text>
      </View>

      {/* Current patrol region info */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>📍 Current Patrolling Region</Text>
        {activeMission ? (
          <>
            <Text style={styles.coord}>
              Lat: {activeMission.lat.toFixed(4)} | Lng: {activeMission.lng.toFixed(4)}
            </Text>
            <Text style={{ marginTop: 6 }}>Radius: {activeMission.radius ?? "—"} meters</Text>
            <Text style={{ marginTop: 4 }}>Status: {activeMission.endTime ? "Completed" : "Active"}</Text>
          </>
        ) : (
          <Text style={styles.coord}>No active mission</Text>
        )}
      </View>

      {/* Mini map showing circle and drone */}
      <View style={styles.mapBox}>
        {region ? (
          <MapView
            style={styles.map}
            initialRegion={{
              latitude: region.latitude,
              longitude: region.longitude,
              latitudeDelta: 0.01,
              longitudeDelta: 0.01,
            }}
            showsUserLocation
          >
            {/* center pin */}
            <Marker coordinate={region} pinColor="red" />

            {/* circle of patrol */}
            {activeMission && (
              <Circle
                center={{ latitude: activeMission.lat, longitude: activeMission.lng }}
                radius={parseFloat(activeMission.radius) || 60}
                strokeColor="rgba(0,122,255,0.9)"
                fillColor="rgba(0,122,255,0.12)"
                strokeWidth={2}
              />
            )}

            {/* drone visual marker */}
            {dronePos && (
              <Marker coordinate={dronePos} anchor={{ x: 0.5, y: 0.5 }}>
                <Image source={require("../assets/images/drone.png")} style={{ width: 28, height: 28 }} />
              </Marker>
            )}
          </MapView>
        ) : (
          <View style={styles.noMap}>
            <Text style={{ color: "#666" }}>Map will appear when a mission is active</Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff", padding: 12 },
  header: { fontSize: 20, fontWeight: "700", color: "red", marginBottom: 12 },
  feedContainer: {
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 10,
    overflow: "hidden",
    marginBottom: 12,
    backgroundColor: "#f9f9f9",
  },
  feed: { width: "100%", height: 180, resizeMode: "cover" },
  feedCaption: {
    textAlign: "center",
    padding: 6,
    fontSize: 14,
    color: "#444",
  },
  card: {
    backgroundColor: "#f2f6ff",
    padding: 12,
    borderRadius: 10,
    marginBottom: 10,
  },
  cardTitle: { fontWeight: "700", fontSize: 16, color: "#004aad", marginBottom: 6 },
  coord: { fontSize: 14, color: "#222" },
  mapBox: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#ddd",
    borderRadius: 10,
    overflow: "hidden",
  },
  map: { flex: 1 },
  noMap: { flex: 1, alignItems: "center", justifyContent: "center" },
});