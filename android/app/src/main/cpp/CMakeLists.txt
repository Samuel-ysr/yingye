cmake_minimum_required(VERSION 3.22.1)
project(yinge_native CXX)

set(CMAKE_CXX_STANDARD 14)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# LibRaw（静态编译，无外部依赖）
file(GLOB LIBRAW_SOURCES CONFIGURE_DEPENDS
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/decoders/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/demosaic/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/integration/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/metadata/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/postprocessing/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/preprocessing/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/tables/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/utils/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/write/*.cpp
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src/x3f/*.cpp
)

add_library(raw STATIC ${LIBRAW_SOURCES})
target_include_directories(raw PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/libraw
    ${CMAKE_CURRENT_SOURCE_DIR}/libraw/src
)
target_compile_definitions(raw PRIVATE LIBRAW_NODLL=1)

add_library(yinge SHARED raw_decode.cpp)
target_link_libraries(yinge raw)

find_library(log-lib log)
target_link_libraries(yinge ${log-lib})
