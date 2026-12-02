-- CreateTable
CREATE TABLE "Device" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SensorReading" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "ts" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL,
    "delayMs" INTEGER NOT NULL,
    "ph" REAL,
    "suhu" REAL,
    "do" REAL
);

-- CreateTable
CREATE TABLE "ActuatorReading" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "ts" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL,
    "aerator" REAL NOT NULL,
    "heater" INTEGER NOT NULL,
    "pompaBuang" INTEGER NOT NULL,
    "pompaIsi" INTEGER NOT NULL
);

-- CreateTable
CREATE TABLE "ControlReading" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "ts" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL,
    "mode" TEXT NOT NULL,
    "metode" TEXT NOT NULL,
    "param" TEXT NOT NULL,
    "sp" REAL NOT NULL,
    "pv" REAL,
    "e" REAL NOT NULL,
    "de" REAL NOT NULL,
    "kp" REAL NOT NULL,
    "ki" REAL NOT NULL,
    "kd" REAL NOT NULL,
    "u" REAL NOT NULL
);

-- CreateTable
CREATE TABLE "DeviceStatusLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "online" BOOLEAN NOT NULL,
    "fw" TEXT,
    "ip" TEXT,
    "rssi" INTEGER,
    "uptimeS" INTEGER,
    "heap" INTEGER,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Command" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "msg" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ackAt" DATETIME,
    "latencyMs" INTEGER
);

-- CreateTable
CREATE TABLE "ControlSetting" (
    "deviceId" TEXT NOT NULL,
    "param" TEXT NOT NULL,
    "sp" REAL,
    "kp" REAL,
    "ki" REAL,
    "kd" REAL,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("deviceId", "param")
);

-- CreateTable
CREATE TABLE "Threshold" (
    "param" TEXT NOT NULL PRIMARY KEY,
    "safeMin" REAL NOT NULL,
    "safeMax" REAL NOT NULL,
    "warnMin" REAL NOT NULL,
    "warnMax" REAL NOT NULL
);

-- CreateTable
CREATE TABLE "MqttTestSession" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "received" INTEGER NOT NULL DEFAULT 0,
    "lost" INTEGER NOT NULL DEFAULT 0,
    "avgDelayMs" REAL,
    "minDelayMs" INTEGER,
    "maxDelayMs" INTEGER,
    "successRate" REAL
);

-- CreateTable
CREATE TABLE "ResponseTest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "deviceId" TEXT NOT NULL,
    "param" TEXT NOT NULL,
    "metode" TEXT NOT NULL,
    "sp" REAL NOT NULL,
    "band" REAL NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "initialValue" REAL,
    "finalValue" REAL,
    "overshootPct" REAL,
    "settlingTimeS" REAL,
    "steadyStateErrorPct" REAL,
    "status" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "actor" TEXT,
    "event" TEXT NOT NULL,
    "detail" TEXT
);

-- CreateTable
CREATE TABLE "User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "SensorReading_deviceId_ts_idx" ON "SensorReading"("deviceId", "ts");

-- CreateIndex
CREATE INDEX "ActuatorReading_deviceId_ts_idx" ON "ActuatorReading"("deviceId", "ts");

-- CreateIndex
CREATE INDEX "ControlReading_deviceId_param_ts_idx" ON "ControlReading"("deviceId", "param", "ts");

-- CreateIndex
CREATE INDEX "DeviceStatusLog_deviceId_at_idx" ON "DeviceStatusLog"("deviceId", "at");

-- CreateIndex
CREATE INDEX "Command_deviceId_createdAt_idx" ON "Command"("deviceId", "createdAt");

-- CreateIndex
CREATE INDEX "ResponseTest_deviceId_param_metode_idx" ON "ResponseTest"("deviceId", "param", "metode");

-- CreateIndex
CREATE INDEX "ActivityLog_at_idx" ON "ActivityLog"("at");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
