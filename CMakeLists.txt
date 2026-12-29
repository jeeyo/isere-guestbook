# A guestbook on a microcontroller: the page and the handler in app/, isère's Postgres client
# (isere/lib/pg.js) under them, and the database's CA in flash for TLS.
#
#   cmake -B build                                   # Linux, QuickJS
#   cmake -B build-k64f -DISERE_BOARD=frdm-k64f -DJS_RUNTIME=jerryscript \
#     -DGUESTBOOK_DATABASE_URL='postgres://guestbook:...@<host>:5432/<db>?sslmode=verify-full' \
#     -DGUESTBOOK_CA_FILE=<pem>
#   cmake --build build-k64f
#
# Both can be environment variables instead (db/demo.sh writes them), and neither is committed:
#   GUESTBOOK_DATABASE_URL  goes into the firmware's env as database_url. Without it,
#                           database_url is isere.json's (empty) or, on Linux, ISERE_CONFIG's.
#   GUESTBOOK_CA_FILE       the CA that signs the database's certificate, embedded in flash.
#                           A board needs it for TLS; Linux falls back to the system's bundle.
cmake_minimum_required(VERSION 3.21)

# isère, from the isere/ submodule (or ISERE_PATH), and the board's toolchain
include(isere/cmake/isere_import.cmake)

project(isere_guestbook C CXX ASM)

isere_init()

# cached, so a build that re-runs CMake by itself keeps them
foreach(var GUESTBOOK_DATABASE_URL GUESTBOOK_CA_FILE)
  if(NOT ${var} AND DEFINED ENV{${var}})
    set(${var} "$ENV{${var}}" CACHE STRING "see the top of CMakeLists.txt" FORCE)
  endif()
endforeach()

set(manifest ${CMAKE_CURRENT_SOURCE_DIR}/isere.json)
if(GUESTBOOK_DATABASE_URL)
  # isere.json with the URL in env, in the build directory only
  file(READ ${manifest} json)
  string(JSON json SET "${json}" env database_url "\"${GUESTBOOK_DATABASE_URL}\"")
  file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/isere.json.tmp "${json}")
  file(COPY_FILE ${CMAKE_CURRENT_BINARY_DIR}/isere.json.tmp ${CMAKE_CURRENT_BINARY_DIR}/isere.json ONLY_IF_DIFFERENT)
  set(manifest ${CMAKE_CURRENT_BINARY_DIR}/isere.json)
  set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/isere.json)
endif()

set(ca)
if(GUESTBOOK_CA_FILE)
  set(ca CA_FILE ${GUESTBOOK_CA_FILE})
endif()

# isère's lib/ first, so './pg.js' comes from there
isere_add_app(isere_guestbook APP_DIRS ${ISERE_PATH}/lib app MANIFEST ${manifest} ${ca})
