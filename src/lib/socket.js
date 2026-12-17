import { io } from "socket.io-client";
import { config } from "../config";

const SOCKET_URL = config.SOCKET_URL;

// The server authenticates the handshake with the session token and joins the user's workspace rooms.
export const socket = io(SOCKET_URL, {
  autoConnect: Boolean(localStorage.getItem('token')),
  withCredentials: true,
  auth: (cb) => cb({ token: localStorage.getItem('token') }),
  reconnection: true,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  reconnectionAttempts: Infinity,
});

const disconnectSocket = () => {
  if (socket && (socket.connected == true)) {
    socket.close();
  }
};
export const connectSocket = () => {
  if (socket && (socket.connected == false) && localStorage.getItem('token')) {
    socket.connect();
  }
};

window.addEventListener("pagehide", (event) => {
  disconnectSocket();
});
window.addEventListener("pageshow", (event) => {
  connectSocket();
});

// Debugging
socket.on("connect", () => {
  
});

socket.on("disconnect", () => {
  
});
