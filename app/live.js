// app/live.js
import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Image, Platform } from "react-native";
import MapView, { Marker, Circle } from "react-native-maps";
import axios from "axios";
import { io } from "socket.io-client";
import { DeviceEventEmitter } from "react-native";
import * as Location from "expo-location";

const BACKEND = "http://172.16.38.9:3000";

/** Helpers */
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
  const [activeMission, setActiveMission] = useState(null);
  const socketRef = useRef(null);

  // visual orbit
  const [dronePos, setDronePos] = useState(null);
  const circlePointsRef = useRef([]);
  const orbitIdxRef = useRef(0);
  const orbitIntervalRef = useRef(null);

  // controlled map region
  const [region, setRegion] = useState(null);
  const mapRef = useRef(null);

  // safe numeric coercion
  const toNum = (v, fallback = null) => {
    if (v == null) return fallback;
    const n = typeof v === "number" ? v : parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  };

  useEffect(() => {
    let mounted = true;

    const fetchLatest = async () => {
      try {
        const res = await axios.get(`${BACKEND}/history`);
        console.log("LIVE: /history result length:", Array.isArray(res.data) ? res.data.length : typeof res.data);
        if (!mounted) return;
        if (res.data && res.data.length > 0) {
          const latest = res.data[0];
          const lat = toNum(latest.lat, null);
          const lng = toNum(latest.lng, null);
          console.log("LIVE: mission coords from backend", { lat: latest.lat, lng: latest.lng, parsed: { lat, lng } });
          if (lat != null && lng != null) {
            const m = { ...latest, lat, lng, radius: toNum(latest.radius, 60) };
            setActiveMission(m);
            setRegion({ latitude: lat, longitude: lng, latitudeDelta: 0.01, longitudeDelta: 0.01 });
            startOrbitForMission(m);
            return;
          } else {
            console.warn("LIVE: latest mission missing valid lat/lng");
          }
        }

        // fallback -> device location so map is never empty
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== "granted") {
          console.warn("LIVE: location permission not granted");
          return;
        }
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (!mounted) return;
        const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        console.log("LIVE: fallback device location", loc);
        setRegion({ ...loc, latitudeDelta: 0.02, longitudeDelta: 0.02 });
      } catch (e) {
        console.warn("LIVE: fetchLatest error", e);
        // best-effort fallback to device location
        try {
          const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
          if (!mounted) return;
          setRegion({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, latitudeDelta: 0.02, longitudeDelta: 0.02 });
        } catch (err) {
          console.warn("LIVE: location fallback failed", err);
        }
      }
    };

    fetchLatest();

    // sockets
    socketRef.current = io(BACKEND, { transports: ["websocket"] });

    socketRef.current.on("launch", (mission) => {
      const lat = toNum(mission.lat, null);
      const lng = toNum(mission.lng, null);
      console.log("LIVE socket launch event", mission);
      if (lat == null || lng == null) {
        console.warn("LIVE: launch event missing lat/lng");
        return;
      }
      const m = { ...mission, lat, lng, radius: toNum(mission.radius, 60) };
      setActiveMission(m);
      setRegion({ latitude: lat, longitude: lng, latitudeDelta: 0.01, longitudeDelta: 0.01 });
      startOrbitForMission(m);
    });

    socketRef.current.on("complete", (mission) => {
      const lat = toNum(mission.lat, null) ?? toNum(mission.endLat, null);
      const lng = toNum(mission.lng, null) ?? toNum(mission.endLng, null);
      console.log("LIVE socket complete event", { raw: mission, parsed: { lat, lng } });
      const m = { ...mission, lat, lng, radius: toNum(mission.radius, 60) };
      setActiveMission(m);
      if (lat != null && lng != null) setRegion({ latitude: lat, longitude: lng, latitudeDelta: 0.01, longitudeDelta: 0.01 });
      stopOrbit();
      if (lat != null && lng != null) setDronePos({ latitude: mission.endLat ?? mission.lat, longitude: mission.endLng ?? mission.lng });
    });

    const localListener = (mission) => {
      const lat = toNum(mission.lat, null);
      const lng = toNum(mission.lng, null);
      console.log("LIVE local missionReturned event", mission);
      if (lat == null || lng == null) return;
      const m = { ...mission, lat, lng, radius: toNum(mission.radius, 60) };
      setActiveMission(m);
      setRegion({ latitude: lat, longitude: lng, latitudeDelta: 0.01, longitudeDelta: 0.01 });
      stopOrbit();
      setDronePos({ latitude: mission.endLat ?? mission.lat, longitude: mission.endLng ?? mission.lng });
    };
    DeviceEventEmitter.addListener("missionReturned", localListener);

    return () => {
      mounted = false;
      if (socketRef.current) socketRef.current.disconnect();
      DeviceEventEmitter.removeListener("missionReturned", localListener);
      stopOrbit();
    };
  }, []);

  // animate map when region changes
  useEffect(() => {
    if (!region || !mapRef.current) return;
    // small delay to ensure map is ready
    try {
      mapRef.current.animateToRegion(region, 600);
      console.log("LIVE: animateToRegion called", region);
    } catch (e) {
      console.warn("LIVE: animateToRegion failed", e);
    }
  }, [region]);

  // Orbit helpers
  const startOrbitForMission = (mission) => {
    stopOrbit();
    if (!mission || mission.lat == null || mission.lng == null) return;
    const center = { latitude: mission.lat, longitude: mission.lng };
    const radiusMeters = parseFloat(mission.radius) || 60;
    const pts = computeCirclePoints(center, radiusMeters, 180);
    circlePointsRef.current = pts;
    orbitIdxRef.current = 0;
    if (pts.length > 0) setDronePos(pts[0]);

    const periodSec = 30;
    const tickMs = Math.max(20, Math.floor((periodSec * 1000) / pts.length));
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

  const renderFeed = () => {
    const url = activeMission?.liveFeedUrl;
    if (url) {
      return (
        <Image source={{ uri: url }} style={styles.feed} resizeMode="cover" />
      );
    }
    return (
      <View style={{ width: "100%", height: 180 }}>
        <Image source={{ uri: "https://i.ibb.co/2d4k7qR/live-placeholder.jpg" }} style={styles.feed} resizeMode="cover" />
        <View style={styles.feedOverlay}>
          <Text style={styles.cameraIcon}>📸</Text>
          <Text style={styles.overlayText}>Live Feed</Text>
        </View>
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <Text style={styles.header}>🔴 Live Surveillance</Text>

      <View style={styles.feedContainer}>
        {renderFeed()}
        <Text style={styles.feedCaption}>
          {activeMission ? "Live feed (mission active)" : "No active mission — placeholder feed"}
        </Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>📍 Current Patrolling Region</Text>
        {activeMission ? (
          <>
            <Text style={styles.coord}>
              Lat: {Number(activeMission.lat).toFixed(4)} | Lng: {Number(activeMission.lng).toFixed(4)}
            </Text>
            <Text style={{ marginTop: 6 }}>Radius: {activeMission.radius ?? "—"} meters</Text>
            <Text style={{ marginTop: 4 }}>Status: {activeMission.endTime ? "Completed" : "Active"}</Text>
          </>
        ) : (
          <Text style={styles.coord}>No active mission</Text>
        )}
      </View>

      <View style={styles.mapBox}>
        {region ? (
          <MapView
            ref={mapRef}
            style={styles.map}
            region={region}
            showsUserLocation
            showsMyLocationButton
          >
            <Marker coordinate={{ latitude: region.latitude, longitude: region.longitude }} pinColor="red" />

            {activeMission && activeMission.lat != null && activeMission.lng != null && (
              <Circle
                center={{ latitude: activeMission.lat, longitude: activeMission.lng }}
                radius={parseFloat(activeMission.radius) || 60}
                strokeColor="rgba(0,122,255,0.9)"
                fillColor="rgba(0,122,255,0.12)"
                strokeWidth={2}
              />
            )}

            {dronePos && (
              <Marker coordinate={dronePos} anchor={{ x: 0.5, y: 0.5 }}>
                <Image source={require("../assets/images/drone.png")} style={{ width: 28, height: 28 }} />
              </Marker>
            )}
          </MapView>
        ) : (
          <View style={styles.noMap}>
            <Text style={{ color: "#666" }}>Loading map... (grant location permission if asked)</Text>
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
  feedOverlay: {
    position: "absolute",
    left: 0, right: 0, top: 0, bottom: 0,
    backgroundColor: "rgba(0,0,0,0.25)",
    alignItems: "center",
    justifyContent: "center",
  },
  cameraIcon: { fontSize: 36, color: "#fff", marginBottom: 6 },
  overlayText: { color: "#fff", fontWeight: "700", fontSize: 16 },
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