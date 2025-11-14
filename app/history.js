// app/history.js
import React, { useEffect, useState, useRef } from "react";
import {
  ScrollView,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Linking,
  Alert,
  Platform,
  DeviceEventEmitter, // added to listen to local events
} from "react-native";
import axios from "axios";
import { io } from "socket.io-client";

const BACKEND = "http://172.16.38.9:3000"; // <-- keep :3000

export default function HistoryScreen() {
  const [history, setHistory] = useState([]);
  const socketRef = useRef(null);

  useEffect(() => {
    fetchHistory();

    // connect socket once
    socketRef.current = io(BACKEND, { transports: ["websocket"] });

    // When a mission is launched, backend emits 'launch' with mission object
    socketRef.current.on("launch", (mission) => {
      setHistory(prev => {
        // avoid duplicates: if id already present, ignore
        if (prev.some(m => m.id === mission.id)) return prev;
        return [mission, ...prev];
      });
    });

    // When backend marks complete it emits 'complete' with updated mission
    socketRef.current.on("complete", (mission) => {
      setHistory(prev => {
        const idx = prev.findIndex(m => m.id === mission.id);
        if (idx === -1) {
          // not found — add at top
          return [mission, ...prev];
        } else {
          const copy = [...prev];
          copy[idx] = mission;
          // keep newest first (start time descending)
          copy.sort((a,b) => new Date(b.startTime || b.time) - new Date(a.startTime || a.time));
          return copy;
        }
      });
    });

    // NEW: listen to local event when user returns drone so history updates instantly
    const localListener = (mission) => {
      // mission should be an object with at least id, lat, lng, radius, duration, endTime, etc.
      setHistory(prev => {
        if (!mission || !mission.id) {
          return prev;
        }
        const idx = prev.findIndex(m => m.id === mission.id);
        if (idx === -1) {
          return [mission, ...prev];
        } else {
          const copy = [...prev];
          copy[idx] = mission;
          copy.sort((a,b) => new Date(b.startTime || b.time) - new Date(a.startTime || a.time));
          return copy;
        }
      });
    };

    DeviceEventEmitter.addListener("missionReturned", localListener);

    return () => {
      // cleanup
      if (socketRef.current) socketRef.current.disconnect();
      DeviceEventEmitter.removeListener("missionReturned", localListener);
    };
  }, []);

  const fetchHistory = async () => {
    try {
      const r = await axios.get(`${BACKEND}/history`);
      const data = r.data || [];
      // sort newest first
      data.sort((a,b) => new Date(b.startTime || b.time) - new Date(a.startTime || a.time));
      setHistory(data);
    } catch (e) {
      console.error("fetchHistory error", e);
    }
  };

  const deleteMission = async (id) => {
    try {
      await axios.delete(`${BACKEND}/delete/${id}`);
      setHistory(prev => prev.filter(m => m.id !== id));
    } catch (e) {
      Alert.alert("Delete failed");
    }
  };

  const openInMaps = (lat, lng) => {
    if (!lat || !lng) return Alert.alert("No coordinates");
    const url = Platform.OS === "ios" ? `http://maps.apple.com/?ll=${lat},${lng}` : `geo:${lat},${lng}?q=${lat},${lng}`;
    Linking.openURL(url).catch(() => {
      const web = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
      Linking.openURL(web);
    });
  };

  const formatTimestamp = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return d.toLocaleString();
  };

  return (
    <ScrollView style={{ flex: 1, padding: 12 }}>
      <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 10 }}>Mission History</Text>
      {history.length === 0 && <Text>No missions yet.</Text>}

      {history.map(m => (
        <View key={m.id} style={styles.card}>
          <Text style={styles.rowTitle}>📍 Location</Text>
          <Text>Lat: {Number(m.lat).toFixed(4)} | Lng: {Number(m.lng).toFixed(4)}</Text>

          <View style={{ height: 8 }} />
          <Text style={styles.rowTitle}>🌀 Radius</Text>
          <Text>{m.radius} meters</Text>

          <View style={{ height: 8 }} />
          <Text style={styles.rowTitle}>⏱ Duration</Text>
          <Text>{m.actualDurationMin ?? m.duration} minutes</Text>

          <View style={{ height: 8 }} />
          <Text style={styles.rowTitle}>📅 Timestamp</Text>
          <Text>{formatTimestamp(m.endTime ?? m.startTime ?? m.time)}</Text>

          <View style={{ flexDirection: "row", marginTop: 10 }}>
            <TouchableOpacity style={styles.openBtn} onPress={() => openInMaps(m.endLat ?? m.lat, m.endLng ?? m.lng)}>
              <Text style={{ color: "white", fontWeight: "700" }}>📍 Open in Maps</Text>
            </TouchableOpacity>

            <View style={{ width: 12 }} />

            <TouchableOpacity style={styles.deleteBtn} onPress={() => deleteMission(m.id)}>
              <Text style={{ color: "white", fontWeight: "700" }}>🗑 Delete</Text>
            </TouchableOpacity>
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: "#fff",
    marginBottom: 12,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 6,
    elevation: 2,
  },
  rowTitle: { fontWeight: "700", marginBottom: 4 },
  openBtn: { flex: 1, backgroundColor: "#1e88ff", padding: 10, borderRadius: 8, alignItems: "center" },
  deleteBtn: { backgroundColor: "#d9534f", padding: 10, borderRadius: 8, alignItems: "center" },
});