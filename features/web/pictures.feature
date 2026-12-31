Feature: Pictures and files in a thread
  Messages can carry pictures, videos, sound and other files: those the user
  attached, and those the character sent from its workspace. The web client
  shows what a browser can show, and names the rest.

  Background:
    Given the web client is open on the character "ada"
    And the thread "Garden" is open

  Rule: Pictures and files are shown with the message they came with

    Scenario: What the user attached
      Given the user has sent a picture and a PDF with a message
      When the user looks at the message
      Then the picture is shown below its words, and the PDF is named

    Scenario: Pictures the character sent
      Given ada's reply has one picture in the middle of its words and one the words don't mention
      When the user looks at the reply
      Then the first picture stands where the words put it
      And the other comes after the words

    Scenario: A picture that could not be sent
      Given ada tried to send a picture that could not be sent
      When the user looks at the reply
      Then the picture is named where it would have been, with the reason

    Scenario: Pictures that a tool brought back
      Given one of ada's tools has returned a picture
      When the user opens the tool call
      Then the picture is shown with what the tool returned

    Scenario: A video in a reply
      Given ada has sent a video
      When the user looks at the reply
      Then the video plays on its own, over and over, without sound
      And the user can pause it and turn the sound on

    Scenario: A sound in a reply
      Given ada has sent a sound
      When the user looks at the reply
      Then the sound is named, with a player below its name
      And it plays only once the user starts it

    Scenario Outline: A video or a sound that the browser can't play
      Given ada has sent <file> in a format the browser can't play
      When the user looks at the reply
      Then it is named, with the reason

      Examples:
        | file    |
        | a video |
        | a sound |

  Rule: A picture can be seen in full and downloaded

    Scenario: Opening a picture
      When the user clicks a picture in the thread
      Then it opens in full, made to fit the window
      And clicking it again shows it at its own size
      And the user can download it

  Rule: All the pictures of a thread can be seen in one place

    Scenario: The pictures and videos of a thread
      Given the thread "Garden" has 3 pictures and a video in its current messages
      When the user chooses Images in the thread's menu
      Then all four are shown
      And from one opened in full the user can go to the next and the previous

    Scenario: The pictures of an earlier segment
      Given the user is reading an earlier segment of "Garden"
      When the user chooses Images in the thread's menu
      Then the pictures of that segment are shown, and none of the others
      And the ones from messages that haven't been loaded can be loaded
