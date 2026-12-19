const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {getFirestore} = require("firebase-admin/firestore");

initializeApp();

exports.deleteTeacherAccount = onCall({region: "us-central1"}, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Требуется вход директора.");
  }

  const teacherId = request.data && request.data.teacherId;
  if (typeof teacherId !== "string" || !teacherId.trim()) {
    throw new HttpsError("invalid-argument", "Не указан идентификатор учителя.");
  }
  if (teacherId === request.auth.uid) {
    throw new HttpsError("failed-precondition", "Нельзя удалить собственную учётную запись.");
  }

  const db = getFirestore();
  const directorSnap = await db.doc("users/" + request.auth.uid).get();
  if (!directorSnap.exists || directorSnap.data().role !== "school_director" || !directorSnap.data().schoolId) {
    throw new HttpsError("permission-denied", "Удалять учителей может только директор школы.");
  }

  const schoolId = directorSnap.data().schoolId;
  const teacherRef = db.doc("schools/" + schoolId + "/teachers/" + teacherId);
  const teacherSnap = await teacherRef.get();
  if (!teacherSnap.exists) {
    throw new HttpsError("not-found", "Учитель не найден в вашей школе.");
  }

  const userRef = db.doc("users/" + teacherId);
  const userSnap = await userRef.get();
  if (!userSnap.exists || userSnap.data().role !== "teacher" || userSnap.data().schoolId !== schoolId) {
    throw new HttpsError("permission-denied", "Учётная запись не относится к вашей школе.");
  }

  const auth = getAuth();

  // Сначала блокируем вход. Если удаление документов не удастся,
  // аккаунт останется заблокированным, и операцию можно безопасно повторить.
  try {
    await auth.updateUser(teacherId, {disabled: true});
  } catch (error) {
    if (error.code !== "auth/user-not-found") {
      throw new HttpsError("internal", "Не удалось временно отключить вход учителя: " + error.message);
    }
  }

  // Удаляем Auth-пользователя до документов. Если пакет Firestore
  // завершится ошибкой, повторный вызов увидит auth/user-not-found
  // и сможет завершить очистку оставшихся документов.
  try {
    await auth.deleteUser(teacherId);
  } catch (error) {
    if (error.code !== "auth/user-not-found") {
      throw new HttpsError("internal", "Не удалось удалить учётную запись Firebase Authentication: " + error.message);
    }
  }

  // Удаляем связанные документы одной атомарной операцией Firestore.
  // При ошибке этот шаг можно повторить: удаление Auth выше идемпотентно.
  const batch = db.batch();
  batch.delete(teacherRef);
  batch.delete(userRef);
  batch.delete(db.doc("teacherApplications/" + teacherId));
  await batch.commit();

  return {success: true, teacherId};
});
